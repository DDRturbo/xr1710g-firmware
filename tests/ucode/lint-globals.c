/*
 * Offline lint: report every variable a ucode file reads or writes that the
 * compiler could not resolve to a local, upvalue or import, and that the
 * runtime does not provide as a global (stdlib functions, ARGV, ...).
 *
 * ucode resolves names at compile time and emits I_LVAR/I_SVAR/I_UVAR only for
 * names it could not find in scope. In strict mode each of those is a runtime
 * "access to undeclared variable" error; without strict mode it silently reads
 * null. Function declarations are not hoisted, so calling a function declared
 * further down the file lands here too. Using the compiler's own resolution
 * gives exact answers instead of a hand-written parser's guesses.
 *
 * Built and run by tests/run-offline.sh against the locked host ucode build.
 * Never packaged (tests/ is outside feeds/).
 *
 * usage: lint-globals [-L dir]... [-g name]... [-T] [-m] file
 *   -L dir  add dir/NAME.uc and dir/NAME.so to the module search path
 *   -T      template mode
 *   -m      compile as module (file has top-level export)
 *   -g name a global the host runtime provides (e.g. uhttpd for the
 *           uhttpd ucode handler)
 * Output: "file:line: undeclared variable NAME" per finding; exit 1 if any.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <endian.h>

#include "ucode/compiler.h"
#include "ucode/lib.h"
#include "ucode/vm.h"
#include "ucode/source.h"
#include "ucode/internal/types.h"
#include "ucode/internal/vm.h"

extern const int8_t uc_vm_insn_format[];
size_t uc_program_function_srcpos(uc_function_t *fn, size_t off);
uc_source_t *uc_program_function_source(uc_function_t *fn);

/* Mirrors vallist.c (TAG_STR / TAG_LSTR); names are always strings. */
#define TAG_BITS 3
#define TAG_MASK ((1LL << (64 - TAG_BITS)) - 1)

static int
constant_name(uc_value_list_t *list, size_t idx, char *buf, size_t buflen)
{
	uint64_t tag;
	size_t len, off, n;

	if (idx >= list->isize)
		return -1;

	tag = list->index[idx];

	switch (tag & ((1 << TAG_BITS) - 1)) {
	case 4: /* TAG_STR: up to 7 bytes inline */
		len = (tag >> TAG_BITS) & ((1 << (8 - TAG_BITS)) - 1);
		for (n = 0; n < len && n + 1 < buflen; n++)
			buf[n] = (char)(tag >> ((n + 1) << 3));
		buf[n] = 0;
		return 0;

	case 5: /* TAG_LSTR: be32 length + bytes in data */
		off = (tag >> TAG_BITS) & TAG_MASK;
		if (off + 4 > list->dsize)
			return -1;
		len = be32toh(*(uint32_t *)(list->data + off));
		if (off + 4 + len > list->dsize || len + 1 > buflen)
			return -1;
		memcpy(buf, list->data + off + 4, len);
		buf[len] = 0;
		return 0;

	default:
		return -1;
	}
}

/* Mirrors uc_program_function_load(): ids count from 1 in list order. */
static uc_function_t *
function_by_id(uc_program_t *prog, size_t id)
{
	size_t i = 1;

	for (uc_function_t *fn = (uc_function_t *)prog->functions.prev;
	     fn != (uc_function_t *)&prog->functions;
	     fn = (uc_function_t *)fn->progref.prev)
		if (i++ == id)
			return fn;

	return NULL;
}

static void
add_search_dir(uc_parse_config_t *config, const char *dir)
{
	char *p;

	if (asprintf(&p, "%s/*.so", dir) < 0)
		exit(2);
	uc_search_path_add(&config->module_search_path, p);
	free(p);

	if (asprintf(&p, "%s/*.uc", dir) < 0)
		exit(2);
	uc_search_path_add(&config->module_search_path, p);
	free(p);
}

int
main(int argc, char **argv)
{
	uc_parse_config_t config = { .raw_mode = true };
	uc_vm_t vm = { 0 };
	uc_value_t *scope;
	uc_program_t *prog;
	uc_source_t *src;
	char *err = NULL, name[256];
	const char *file = NULL, *extra[16];
	int nextra = 0;
	int i, findings = 0;

	uc_search_path_init(&config.module_search_path);

	for (i = 1; i < argc; i++) {
		if (!strcmp(argv[i], "-L") && i + 1 < argc)
			add_search_dir(&config, argv[++i]);
		else if (!strcmp(argv[i], "-T"))
			config.raw_mode = false;
		else if (!strcmp(argv[i], "-g") && i + 1 < argc && nextra < 16)
			extra[nextra++] = argv[++i];
		else if (!strcmp(argv[i], "-m"))
			config.compile_module = true;
		else
			file = argv[i];
	}

	if (!file) {
		fprintf(stderr, "usage: %s [-L dir]... [-T] [-m] file\n", argv[0]);
		return 2;
	}

	/* What a script may use without declaring it: the runtime's global scope. */
	uc_vm_init(&vm, &config);
	scope = uc_vm_scope_get(&vm);
	uc_stdlib_load(scope);

	src = uc_source_new_file(file);
	if (!src) {
		fprintf(stderr, "%s: cannot open\n", file);
		return 2;
	}

	prog = uc_compile(&config, src, &err);
	if (!prog) {
		fprintf(stderr, "%s: compile failed: %s\n", file, err ? err : "?");
		return 2;
	}

	for (uc_function_t *fn = (uc_function_t *)prog->functions.prev;
	     fn != (uc_function_t *)&prog->functions;
	     fn = (uc_function_t *)fn->progref.prev) {
		uc_chunk_t *chunk = &fn->chunk;
		size_t off = 0;

		while (off < chunk->count) {
			uint8_t op = chunk->entries[off];
			int width;
			uint32_t arg = 0;

			if (op >= __I_MAX) {
				fprintf(stderr, "%s: bytecode decode lost sync in %s at %zu\n", file, fn->name, off);
				return 2;
			}

			width = abs(uc_vm_insn_format[op]);

			if (width == 4 && off + 4 < chunk->count)
				arg = ((uint32_t)chunk->entries[off + 1] << 24) |
				      ((uint32_t)chunk->entries[off + 2] << 16) |
				      ((uint32_t)chunk->entries[off + 3] << 8) |
				      (uint32_t)chunk->entries[off + 4];

			/* Variable-length tails, as the VM consumes them:
			 * - wildcard import: u16 offset + one u32 name index per export
			 * - named dynload: one u32 name index per import
			 * - call with spread arguments: one u16 per spread
			 * - closure of a non-module function: one u32 per upvalue */
			if (op == I_IMPORT && (arg >> 16) == 0xffff)
				width += 2 + 4 * (arg & 0xffff);
			else if (op == I_DYNLOAD && arg)
				width += 4 * (arg & 0xffff);
			else if (op == I_CALL)
				width += 2 * ((arg >> 16) & 0x7fff);
			else if (op == I_CLFN || op == I_ARFN) {
				uc_function_t *target = function_by_id(prog, arg);

				if (!target) {
					fprintf(stderr, "%s: cannot decode closure %u\n", file, arg);
					return 2;
				}

				if (!target->module)
					width += 4 * target->nupvals;
			}

			if ((op == I_LVAR || op == I_SVAR || op == I_UVAR) && off + 4 < chunk->count) {
				bool found = false;

				if (constant_name(&prog->constants, arg & 0xffffff, name, sizeof(name)) == 0) {
					ucv_object_get(scope, name, &found);

					/* Set by the ucode CLI (and rpcd exec plugins) before the script runs. */
					if (!found && (!strcmp(name, "ARGV") || !strcmp(name, "SCRIPT_NAME")))
						found = true;

					for (int k = 0; !found && k < nextra; k++)
						found = !strcmp(name, extra[k]);
				}
				else {
					snprintf(name, sizeof(name), "<constant %u>", arg & 0xffffff);
				}

				if (!found) {
					uc_source_t *fsrc = uc_program_function_source(fn);
					size_t pos = uc_program_function_srcpos(fn, off);
					size_t line = uc_source_get_line(fsrc, &pos);

					printf("%s:%zu: undeclared variable %s (in %s)\n",
					       fsrc->filename, line, name, fn->name[0] ? fn->name : "main");
					findings++;
				}
			}

			off += 1 + width;
		}

		if (off != chunk->count) {
			fprintf(stderr, "%s: bytecode decode overran %s\n", file, fn->name);
			return 2;
		}
	}

	uc_program_put(prog);
	uc_vm_free(&vm);
	uc_search_path_free(&config.module_search_path);

	return findings ? 1 : 0;
}
