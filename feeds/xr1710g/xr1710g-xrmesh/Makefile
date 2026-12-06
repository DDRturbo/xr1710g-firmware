include $(TOPDIR)/rules.mk

PKG_NAME:=xr1710g-xrmesh
PKG_VERSION:=7.5
PKG_RELEASE:=1
PKG_FLAGS:=nonshared
PKG_FILE_DEPENDS:=$(CURDIR)/files $(CURDIR)/src $(CURDIR)/wifi-patches

include $(INCLUDE_DIR)/package.mk

# go build already uses -s -w. A second sstrip truncates the ELF section-name table.
RSTRIP := :
XR1710G_HOST_GO ?= go
XR1710G_GO_PROXY ?= off

define Package/$(PKG_NAME)
  SECTION:=admin
  CATEGORY:=Administration
  TITLE:=XR1710G xrmesh
  DEPENDS:=+xr1710g-management-base +ip-full +rpcd +ucode-mod-ubus +ucode-mod-uci +ucode-mod-fs +ucode-mod-digest +kmod-veth +flock
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
	mkdir -p $(PKG_BUILD_DIR)/wifi
	cp $(TOPDIR)/package/network/config/wifi-scripts/files-ucode/usr/share/ucode/wifi/common.uc $(TOPDIR)/package/network/config/wifi-scripts/files-ucode/usr/share/ucode/wifi/supplicant.uc $(PKG_BUILD_DIR)/wifi/
	cd $(PKG_BUILD_DIR)/wifi && sha256sum common.uc supplicant.uc > ../wifi-original.sha256
	patch -d $(PKG_BUILD_DIR)/wifi -p10 < $(CURDIR)/wifi-patches/supplicant.patch
endef

define Build/Compile
	cd $(PKG_BUILD_DIR) && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 GOTOOLCHAIN=local \
		GOMODCACHE="$(BUILD_DIR_HOST)/xr1710g-go-modules" GOPROXY="$(XR1710G_GO_PROXY)" GOSUMDB=off $(XR1710G_HOST_GO) build -mod=readonly -trimpath -buildvcs=false -ldflags="-s -w" -o $(PKG_BUILD_DIR)/xrmesh-node .
endef

define Package/$(PKG_NAME)/install
	$(CP) ./files/. $(1)/
	find $(1) -type d -exec chmod 0755 {} +
	find $(1) -type f -exec chmod 0644 {} +
	chmod 0755 $(1)/etc/init.d/xrmesh \
		$(1)/etc/init.d/xrmesh-recover \
		$(1)/usr/libexec/rpcd/xr1710g.mesh \
		$(1)/usr/libexec/xrmesh-node-start \
		$(1)/usr/sbin/xrmesh-decommission \
		$(1)/usr/sbin/xrmesh-provision \
		$(1)/usr/sbin/xrmesh-rejoin \
		$(1)/usr/sbin/xrmesh-role
	$(INSTALL_DIR) $(1)/usr/libexec
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/xrmesh-node $(1)/usr/libexec/xrmesh-node
	$(INSTALL_DIR) $(1)/usr/share/xrmesh/wifi
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/wifi/*.uc $(1)/usr/share/xrmesh/wifi/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/wifi-original.sha256 $(1)/usr/share/xrmesh/wifi/
	$(LN) ../libexec/xrmesh-node $(1)/usr/sbin/xrmesh
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
