include $(TOPDIR)/rules.mk

PKG_NAME:=xr1710g-recovery
PKG_VERSION:=7.4
PKG_RELEASE:=1
PKG_FLAGS:=nonshared
PKG_FILE_DEPENDS:=$(CURDIR)/files

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=admin
  CATEGORY:=Administration
  TITLE:=XR1710G recovery
  DEPENDS:=+xr1710g-management-base +xr1710g-thermal +xr1710g-network +openssl-util +rpcd +ucode-mod-ubus +ucode-mod-digest +ucode-mod-uci +ucode-mod-fs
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
	chmod 0755 $(1)/usr/libexec/rpcd/xr1710g.recovery

endef

$(eval $(call BuildPackage,$(PKG_NAME)))
