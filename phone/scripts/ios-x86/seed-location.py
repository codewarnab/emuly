"""Answer "Allow widgets from Maps to use your location?" with Don't Allow, before the boot.
The alert covers the screen about 2 min after boot and takes every touch. x86sim's own seeding (seedperms.py)
answers the app's location question but not the widget one.   python3 -I seed-location.py <clients.plist>..."""
import plistlib, sys

for path in sys.argv[1:]:
    with open(path, "rb") as f:
        data = plistlib.load(f)
    maps = data.setdefault("icom.apple.Maps:", {"BundleId": "com.apple.Maps", "Authorization": 2})
    if "IncidentalUseMode" not in maps:
        maps["IncidentalUseMode"] = 2   # the value locationd writes for "Don't Allow"
        with open(path, "wb") as f:
            plistlib.dump(data, f, fmt=plistlib.FMT_BINARY)
        print("seed-location: answered the Maps widget question in", path)
