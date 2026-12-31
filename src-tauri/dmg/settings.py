# The install window: dmgbuild -s src-tauri/dmg/settings.py -D app=…/DevLite.app DevLite out.dmg
# dmgbuild writes the window's layout by itself, so it looks the same when no one is logged in
# (Tauri asks the Finder, and skips the design on a build server).
import os.path

app = defines["app"]  # noqa: F821 (given by dmgbuild)
here = defines.get("here", "src-tauri/dmg")  # noqa: F821

format = "UDZO"
filesystem = "HFS+"
files = [app]
symlinks = {"Applications": "/Applications"}
hide_extension = [os.path.basename(app)]
icon = os.path.join(here, "../icons/icon.icns")
background = os.path.join(here, "background.png")

window_rect = ((240, 180), (680, 528))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
icon_size = 112
text_size = 13
icon_locations = {os.path.basename(app): (190, 170), "Applications": (490, 170)}
