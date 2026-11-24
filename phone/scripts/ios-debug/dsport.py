# gdb -x dsport.py with env OWNER_TID (a thread of the task) and PORT_NAME (hex): which object does that name hold?
import gdb, os

tid0 = int(os.environ["OWNER_TID"])
name = int(os.environ["PORT_NAME"], 16)
idx = name >> 8

reg = None
for line in gdb.execute("info variables -q threadRegistry", to_string=True).splitlines():
    line = line.strip()
    if line.startswith("0x") and line.endswith("threadRegistry()::registry") and "guard" not in line:
        fn = gdb.lookup_global_symbol("DarlingServer::threadRegistry()") or gdb.lookup_symbol("DarlingServer::threadRegistry")[0]
        reg = gdb.Value(int(line.split()[0], 16)).cast(fn.type.target().target().pointer()).dereference()
m = reg["_map"]
sp_t = m.type.strip_typedefs().template_argument(1)
u8 = gdb.lookup_type("char").pointer()
threads = []
node = m["_M_h"]["_M_before_begin"]["_M_nxt"]
while int(node):
    threads.append((node.cast(u8) + 16).cast(sp_t.pointer()).dereference()["_M_ptr"])
    node = node["_M_nxt"]

by_xnu = {}
me = None
for th in threads:
    try:
        dt = th["_dtapeThread"]
        if int(dt) > 4096:
            by_xnu[int(dt["xnu_thread"].address)] = th
            if int(th["_tid"]) == tid0:
                me = dt
    except gdb.MemoryError:
        print("bad registry entry", th)
print("me", me); task = me["xnu_thread"]["task"]; print("task", task)
space = task["itk_space"]
print("space table size", int(space["is_table_size"]))
e = space["is_table"][idx]
bits = int(e["ie_bits"])
obj = e["ie_object"]
print("name 0x%x index %d ie_bits 0x%x gen-in-name %d obj %s" % (name, idx, bits, name & 0xff, obj))
if int(obj) >= 4096:
    iob = int(obj["io_bits"])
    print("io_bits 0x%x active %d otype %d kotype %d" % (iob, (iob >> 31) & 1, (iob >> 16) & 0x7fff, iob & 0x3ff))
    port = obj.cast(gdb.lookup_type("struct ipc_port").pointer())
    ko = int(port["kdata"]["kobject"])
    print("kobject 0x%x" % ko)
    th = by_xnu.get(ko)
    if th is not None:
        print("=> thread tid %d nstid %d" % (int(th["_tid"]), int(th["_nstid"])))
    else:
        print("=> kobject is not a live registry thread")
# also print every thread-control name in this space, to map names to tids
tsz = int(space["is_table_size"])
for i in range(1, tsz):
    e = space["is_table"][i]
    o = e["ie_object"]
    if int(o) < 4096:
        continue
    try:
        iob = int(o["io_bits"])
    except gdb.MemoryError:
        continue
    if (iob & 0x3ff) in (2,):  # IKOT_THREAD_CONTROL
        ko = int(o.cast(gdb.lookup_type("struct ipc_port").pointer())["kdata"]["kobject"])
        th = by_xnu.get(ko)
        nm = (i << 8) | ((int(e["ie_bits"]) >> 24) & 0xff)
        print("thread port name 0x%x -> %s" % (nm, ("tid %d" % int(th["_tid"])) if th is not None else "dead/unknown 0x%x" % ko))
