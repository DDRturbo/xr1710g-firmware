# Sourced by validate_firmware_image after platform.sh. rc 74 is non-forceable.
if [ -e /etc/xr1710g/extension-active ] || [ -L /etc/xr1710g/extension-active ] || \
   [ -e /usr/libexec/xr1710g-modules/extension-installed ] || \
   [ -n "$(ls -A /etc/xr1710g/extension.d 2>/dev/null)" ]; then
 platform_check_image() { echo 'Uninstall local extension modules before upgrading base firmware.' >&2; return 74; }
 platform_prepare_image() { return 74; }
fi
