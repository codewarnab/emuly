"""Answer two location questions with Don't Allow, before the boot: "Allow widgets from Maps ..." and Wallet's.
The alert covers the screen about 2 min after boot and takes every touch. x86sim's own seeding (seedperms.py)
answers the app's location question but not the widget one. Wallet's question comes from PassKitCore.framework, not
from the app, so the app's answer does not count; it then covers every app and stops Home.   python3 -I seed-location.py <clients.plist>..."""
import glob, os, plistlib, sys

for path in sys.argv[1:]:
    with open(path, "rb") as f:
        data = plistlib.load(f)
    maps = data.setdefault("icom.apple.Maps:", {"BundleId": "com.apple.Maps", "Authorization": 2})
    # 2 is the value locationd writes for "Don't Allow" and 3 the one for "Allow". A boot that showed the alert
    # leaves 1 (asked, no answer yet), and the alert comes back on the next boot: answer that too.
    if maps.get("IncidentalUseMode") not in (2, 3):
        maps["IncidentalUseMode"] = 2
        with open(path, "wb") as f:
            plistlib.dump(data, f, fmt=plistlib.FMT_BINARY)
        print("seed-location: answered the Maps widget question in", path)
    # The key is the framework's path as iOS sees it: p<path>: under the runtime of this x86sim.
    root = os.path.realpath(path).split("/var/device")[0]
    for lib in glob.glob(root + "/runtimes/*/extracted/Library/Developer/CoreSimulator/Profiles/Runtimes/*.simruntime"
                         "/Contents/Resources/RuntimeRoot/System/Library/PrivateFrameworks/PassKitCore.framework"):
        lib = "/Volumes/SystemRoot" + lib
        kit = data.setdefault("p%s:" % lib, {"BundlePath": lib, "Registered": True, "SupportedAuthorizationMask": 3})
        if "Authorization" not in kit:
            kit["Authorization"] = 1   # what locationd writes for "Don't Allow" (read on 25 Dec 2026)
            with open(path, "wb") as f:
                plistlib.dump(data, f, fmt=plistlib.FMT_BINARY)
            print("seed-location: answered the Wallet question in", path)
