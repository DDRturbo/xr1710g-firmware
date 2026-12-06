include $(TOPDIR)/rules.mk

PKG_NAME:=xr1710g-network
PKG_VERSION:=7.6
PKG_RELEASE:=1
PKG_FLAGS:=nonshared
PKG_FILE_DEPENDS:=$(CURDIR)/files

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=admin
  CATEGORY:=Administration
  TITLE:=XR1710G network
  DEPENDS:=+xr1710g-management-base +rpcd +ucode-mod-ubus +ucode-mod-uci +ucode-mod-fs +ucode-mod-digest +firewall4 +ip-full
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/install
	$(CP) ./files/. $(1)/
	find $(1) -type d -exec chmod 0755 {} +
	find $(1) -type f -exec chmod 0644 {} +
	chmod 0755 $(1)/etc/init.d/xrnetwork-recover \
		$(1)/etc/uci-defaults/96-xr1710g-network \
		$(1)/usr/libexec/rpcd/xr1710g.network
	chmod 0600 $(1)/etc/ppp/xrwan.options
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
