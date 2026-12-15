# Source this file. Environment for the simbox experiment: iOS 27.2 (arm64, translated) on x86sim, in a privileged
# x86 codespace. Everything is under /tmp: the home disk has too little room for the runtime (about 45 GB needed).
export SIMBOX_HOME=/tmp/sb/home APPIMAGE_EXTRACT_AND_RUN=1
export XDG_DATA_HOME=/tmp/sb/xdg/data XDG_CACHE_HOME=/tmp/sb/xdg/cache XDG_STATE_HOME=/tmp/sb/xdg/state XDG_CONFIG_HOME=/tmp/sb/xdg/config
export PATH=/tmp/sb/venv/bin:$PATH
# The phone's name, and the x86sim engine that simbox installed (for commands simbox does not wrap: fps, check, aot).
IOS_PHONE=${IOS_PHONE:-ios27}
X86SIM=$(ls -d /tmp/sb/home/engine/x86sim/releases/*/x86sim.AppImage 2>/dev/null | tail -1 || true)
