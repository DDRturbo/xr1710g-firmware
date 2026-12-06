include $(TOPDIR)/rules.mk

PKG_NAME:=xr1710g-ssh-menu
PKG_VERSION:=7.1
PKG_RELEASE:=1
PKG_FLAGS:=nonshared
PKG_FILE_DEPENDS:=$(CURDIR)/files

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=admin
  CATEGORY:=Administration
  TITLE:=XR1710G ssh-menu
  DEPENDS:=+xr1710g-xrmesh +xr1710g-thermal +xr1710g-flowsense +xr1710g-network +xr1710g-system +xr1710g-recovery +xr1710g-management-base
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
	chmod 0755 $(1)/usr/sbin/xr-menu

endef

$(eval $(call BuildPackage,$(PKG_NAME)))
