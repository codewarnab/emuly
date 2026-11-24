# gdb -x dsfind.py, env TARGET_PORT (hex address): which task holds a right to that port, and which ports in all
# spaces have queued messages (requests that nobody receives).
import gdb, os

target = int(os.environ["TARGET_PORT"], 16)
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
tasks = {}
node = m["_M_h"]["_M_before_begin"]["_M_nxt"]
while int(node):
    th = (node.cast(u8) + 16).cast(sp_t.pointer()).dereference()["_M_ptr"]
    node = node["_M_nxt"]
    try:
        dt = th["_dtapeThread"]
        if int(dt) < 4096:
            continue
        task = dt["xnu_thread"]["task"]
        pid = None
        pr = th["_process"]
        # Thread::_process is a weak_ptr<Process>; Process::_pid is the Linux pid
        pp = pr["_M_ptr"]
        if int(pp):
            pid = int(pp["_pid"])
        tasks.setdefault(int(task), (task, pid))
    except gdb.error:
        continue

def comm(pid):
    try:
        return open("/proc/%d/comm" % pid).read().strip()
    except Exception:
        return "?"

print("tasks:", len(tasks))
for addr, (task, pid) in tasks.items():
    try:
        space = task["itk_space"]
        n = int(space["is_table_size"])
        tab = space["is_table"]
    except gdb.error:
        continue
    for i in range(1, n):
        try:
            e = tab[i]
            o = int(e["ie_object"])
            if o < 4096:
                continue
            bits = int(e["ie_bits"])
            name = (i << 8) | ((bits >> 24) & 0xff)
            if o == target:
                print("HOLDER pid %s (%s) name 0x%x ie_bits 0x%x" % (pid, comm(pid) if pid else "?", name, bits))
            # receive right (MACH_PORT_TYPE_RECEIVE = 0x20000) with queued messages
            if bits & 0x20000:
                p = gdb.Value(o).cast(port_t)
                cnt = int(p["ip_messages"]["data"]["port"]["msgcount"])
                if cnt > 0:
                    k = p["ip_messages"]["data"]["port"]["messages"]["ikmq_base"]; f0 = int(k); j = 0
                    while int(k) and j < 8:
                        h = k["ikm_header"]
                        r, l = int(h["msgh_remote_port"]), int(h["msgh_local_port"])
                        if target in (r, l):
                            print("REPLY-IN-MSG pid %s (%s) port 0x%x id %d" % (pid, comm(pid) if pid else "?", o, int(h["msgh_id"])))
                        k = k["ikm_next"]; j += 1
                        if int(k) == f0: break
                if cnt > 0 and os.environ.get("SHOWQ"):
                    print("QUEUED pid %s (%s) port 0x%x name 0x%x msgcount %d" % (pid, comm(pid) if pid else "?", o, name, cnt))
        except gdb.error:
            continue
