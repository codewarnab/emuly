# gdb -x dstrace.py, env HUNG_PID: for each thread of that process that waits on a special reply port with a
# send-once right out, print the request that made the right (x86sim_req_*) and where the destination port lives.
import gdb, os
hung = int(os.environ["HUNG_PID"])
tids = set(int(t) for t in os.listdir("/proc/%d/task" % hung))
reg = None
for line in gdb.execute("info variables -q threadRegistry", to_string=True).splitlines():
    line = line.strip()
    if line.startswith("0x") and line.endswith("threadRegistry()::registry") and "guard" not in line:
        fn = gdb.lookup_global_symbol("DarlingServer::threadRegistry()") or gdb.lookup_symbol("DarlingServer::threadRegistry")[0]
        reg = gdb.Value(int(line.split()[0], 16)).cast(fn.type.target().target().pointer()).dereference()
m = reg["_map"]
sp_t = m.type.strip_typedefs().template_argument(1)
u8 = gdb.lookup_type("char").pointer()
port_t = gdb.lookup_type("struct ipc_port").pointer()
threads = []
node = m["_M_h"]["_M_before_begin"]["_M_nxt"]
while int(node):
    threads.append((node.cast(u8) + 16).cast(sp_t.pointer()).dereference()["_M_ptr"])
    node = node["_M_nxt"]
task_pid = {}
by_xnu = {}
blocked = 0
for th in threads:
    try:
        dt = th["_dtapeThread"]
        if int(dt) < 4096:
            continue
        by_xnu[int(dt["xnu_thread"].address)] = th
        pp = th["_process"]["_M_ptr"]
        if int(pp):
            task_pid[int(dt["xnu_thread"]["task"]["itk_space"])] = int(pp["_pid"])
    except gdb.error:
        pass
try:
    kspace = int(gdb.parse_and_eval("ipc_space_kernel"))
except gdb.error:
    kspace = -1

def comm(pid):
    try:
        return open("/proc/%d/comm" % pid).read().strip()
    except Exception:
        return "?"

def where(p):
    o = p["ip_object"]
    iob = int(o["io_bits"])
    s = "port 0x%x active %d kotype %d" % (int(p), (iob >> 31) & 1, iob & 0x3ff)
    rcv = int(p["data"]["receiver"])
    if (iob >> 31) & 1:
        if rcv == kspace:
            s += " receiver=KERNEL kobject 0x%x" % int(p["kdata"]["kobject"])
            ko = by_xnu.get(int(p["kdata"]["kobject"]))
            if ko is not None:
                s += " (thread tid %d)" % int(ko["_tid"])
        elif rcv in task_pid:
            pid = task_pid[rcv]
            s += " receiver pid %d (%s) name 0x%x" % (pid, comm(pid), int(p["ip_messages"]["data"]["port"]["receiver_name"]))
        elif rcv == 0:
            s += " receiver=none (in transit or dead)"
        else:
            s += " receiver space 0x%x (no live task)" % rcv
        s += " msgcount %d" % int(p["ip_messages"]["data"]["port"]["msgcount"])
    return s

for th in threads:
    try:
        if int(th["_tid"]) not in tids:
            continue
        x = th["_dtapeThread"]["xnu_thread"]
        if not (int(x["state"]) & 1) or int(x["wait_event"]) != 0:
            continue
        obj = int(x["saved"]["receive"]["object"])
        if obj < 4096:
            continue
        p = gdb.Value(obj).cast(port_t)
        # saved.receive is a union. A port-set receive is not an ipc_port.
        if int(p["ip_object"]["io_bits"]) & 0x7fff0000:
            continue
        if not int(p["ip_specialreply"]):
            continue
        blocked += 1
        print("tid %d waits on special reply port 0x%x: sorights %d msgcount %d" % (int(th["_tid"]), obj, int(p["ip_sorights"]), int(p["ip_messages"]["data"]["port"]["msgcount"])))
        d = int(p["x86sim_req_dest"])
        print("   last request: msgh_id %d seq %d dest 0x%x" % (int(p["x86sim_req_id"]), int(p["x86sim_req_seq"]), d))
        if d > 4096:
            print("   dest:", where(gdb.Value(d).cast(port_t)))
    except gdb.error as e:
        print("err", e)
print("special reply waits:", blocked)
try:
    print("global seq now:", gdb.execute("p *(unsigned int*)&'ipc_kmsg_copyin_header.x86sim_seq'", to_string=True).strip())
except gdb.error as e:
    print("global sequence not available:", e)
