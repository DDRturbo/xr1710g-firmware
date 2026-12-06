include $(TOPDIR)/rules.mk

PKG_NAME:=xr1710g-management-base
PKG_VERSION:=7.7
PKG_RELEASE:=1
PKG_FLAGS:=nonshared
PKG_FILE_DEPENDS:=$(CURDIR)/files $(CURDIR)/src

include $(INCLUDE_DIR)/package.mk

# go build already uses -s -w. A second sstrip truncates the ELF section-name table.
RSTRIP := :
XR1710G_HOST_GO ?= go
XR1710G_GO_PROXY ?= off

define Package/$(PKG_NAME)
  SECTION:=admin
  CATEGORY:=Administration
  TITLE:=XR1710G management-base
  DEPENDS:=+uhttpd +uhttpd-mod-ucode +px5g-mbedtls +libustream-mbedtls +dropbear +rpcd +ucode-mod-ubus +ucode-mod-uci +ucode-mod-fs +ucode-mod-digest +ucode-mod-nl80211 +usign +firewall4 +openssl-util +flock
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
endef

define Build/Compile
	cd $(PKG_BUILD_DIR) && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 GOTOOLCHAIN=local \
		GOMODCACHE="$(BUILD_DIR_HOST)/xr1710g-go-modules" GOPROXY="$(XR1710G_GO_PROXY)" GOSUMDB=off $(XR1710G_HOST_GO) build -mod=readonly -trimpath -buildvcs=false -ldflags="-s -w" -o $(PKG_BUILD_DIR)/xr1710g-webctl .
endef

define Package/$(PKG_NAME)/install
	$(CP) ./files/. $(1)/
	find $(1) -type d -exec chmod 0755 {} +
	find $(1) -type f -exec chmod 0644 {} +
	chmod 0755 $(1)/etc/uci-defaults/95-xr1710g-management \
		$(1)/usr/libexec/rpcd/xr1710g.extension \
		$(1)/usr/libexec/rpcd/xr1710g.web \
		$(1)/usr/libexec/xr1710g-bus \
		$(1)/usr/libexec/xr1710g-rescue-config \
		$(1)/usr/libexec/xr1710g-rebind-rescue
	chmod 0755 $(1)/usr/sbin/xr1710g-sysupgrade $(1)/usr/libexec/xr1710g-extension-channel
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/xr1710g-webctl $(1)/usr/sbin/xr1710g-webctl
	chmod 0755 $(1)/etc/uci-defaults/99-xr1710g-oobe
	chmod 0755 $(1)/usr/libexec/rpcd/xr1710g.credentials
	chmod 0755 $(1)/usr/libexec/rpcd/xr1710g.diag
	chmod 0755 $(1)/usr/libexec/rpcd/xr1710g.firmware
	chmod 0755 $(1)/usr/libexec/rpcd/xr1710g.ssh
	chmod 0755 $(1)/usr/libexec/xr1710g-rescue-config
	chmod 0755 $(1)/usr/share/xr1710g/t6-api-2/factory-wifi-defaults.uc
	chmod 0755 $(1)/usr/share/xr1710g/t6-api-2/network.uc
	chmod 0755 $(1)/usr/share/xr1710g/t6-api-2/wps-topology.uc
	chmod 0755 $(1)/usr/share/xr1710g/t6-api/radio-defaults.uc
endef

# Compose the empty-listener factory configuration with the new API paths.
# Owner configurations with endpoints are handled by first-boot migration.
define Package/$(PKG_NAME)/postinst
#!/bin/sh
if [ -n "$$IPKG_INSTROOT" ]; then
	cfg="$$IPKG_INSTROOT/etc/config/uhttpd"
	template="$$IPKG_INSTROOT/usr/share/xr1710g/defaults/uhttpd"
	if [ -f "$$cfg" ] && ! grep -Eq '^[[:space:]]*(list|option)[[:space:]]+listen_https?[[:space:]]' "$$cfg"; then
		sed '/^[[:space:]]*list[[:space:]]*listen_https[[:space:]]/d' "$$template" > "$$cfg" || exit 1
	fi
fi
exit 0
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
