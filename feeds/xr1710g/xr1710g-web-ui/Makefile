include $(TOPDIR)/rules.mk

PKG_NAME:=xr1710g-web-ui
PKG_VERSION:=7.7
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_FILE_DEPENDS:=$(CURDIR)/files

include $(INCLUDE_DIR)/package.mk

define Package/xr1710g-web-ui
  SECTION:=net
  CATEGORY:=Network
  TITLE:=XR1710G Industrial Web Management UI
  PKGARCH:=all
  DEPENDS:=+xr1710g-management-base
endef

define Package/xr1710g-web-ui/description
  Offline-only industrial dark/light tri-lingual management web UI for XR1710G.
  Installs static assets directly into /www-xr without modifying /etc/config/uhttpd.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

define Build/Compile
endef

define Package/xr1710g-web-ui/install
	$(INSTALL_DIR) $(1)/www-xr/assets/pages
	$(INSTALL_DATA) ./files/www-xr/index.html $(1)/www-xr/index.html
	$(INSTALL_DATA) ./files/www-xr/assets/app.css $(1)/www-xr/assets/app.css
	# Every ES module the pages import (app.js -> pwtoggle.js, region.js, wifi-validate.js, ...).
	$(INSTALL_DATA) ./files/www-xr/assets/*.js $(1)/www-xr/assets/
	$(INSTALL_DATA) ./files/www-xr/assets/pages/*.js $(1)/www-xr/assets/pages/
endef

$(eval $(call BuildPackage,xr1710g-web-ui))
