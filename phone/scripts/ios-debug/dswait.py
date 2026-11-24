# gdb -p $(pgrep -x darlingserver) -batch -x dswait.py : list every darlingserver Thread of the hung processes, with
# its XNU wait (state, event, waitq, receive object) and, for a port receive, the port's queued message count.
import gdb, os

TIDS = {}
for pid in os.environ.get("HUNG_PIDS", "").split():
    try:
        for t in os.listdir("/proc/%s/task" % pid):
            TIDS[int(t)] = pid
    except OSError:
        pass

def children(v):
    vis = gdb.default_visualizer(v)
    if vis is None:
        raise RuntimeError("no pretty printer for %s" % v.type)
    return list(vis.children())

def sp_get(v):  # std::shared_ptr -> pointee pointer
    return v["_M_ptr"]

reg = None
for name in ("'DarlingServer::threadRegistry()::registry'",):
    try:
        reg = gdb.parse_and_eval(name)
    except gdb.error:
        pass
if reg is None:
    syms = gdb.execute("info variables -q threadRegistry", to_string=True)
    print(syms)
    for line in syms.splitlines():
        line = line.strip().rstrip(";")
        if line.startswith("0x") and line.endswith("threadRegistry()::registry") and "guard" not in line:
            fn = gdb.lookup_global_symbol("DarlingServer::threadRegistry()") or gdb.lookup_symbol("DarlingServer::threadRegistry")[0]
            rt = fn.type.target().target()  # function -> reference -> Registry<Thread>
            reg = gdb.Value(int(line.split()[0], 16)).cast(rt.pointer()).dereference()
            break
        if "Registry<DarlingServer::Thread>" in line:
            nm = line.split()[-1].lstrip("*&")
            try:
                reg = gdb.parse_and_eval("'%s'" % nm) if "::" in nm else gdb.parse_and_eval(nm)
                break
            except gdb.error as e:
                print("eval fail", nm, e)
if reg is None:
    raise SystemExit("registry not found")

m = reg["_map"]
pair_t = m.type.strip_typedefs().template_argument(1)  # shared_ptr<Thread>
vals = []
node = m["_M_h"]["_M_before_begin"]["_M_nxt"]
u8 = gdb.lookup_type("char").pointer()
while int(node):
    # libstdc++ _Hash_node: next pointer, then pair<const int, shared_ptr<Thread>> (shared_ptr at +8 inside the pair)
    vals.append((node.cast(u8) + 16).cast(pair_t.pointer()).dereference())
    node = node["_M_nxt"]
print("threads in registry:", len(vals))
for v in vals:
    th = sp_get(v)
    tid = int(th["_tid"])
    if TIDS and tid not in TIDS:
        continue
    dt = th["_dtapeThread"]
    line = "pid %s tid %d nstid %d" % (TIDS.get(tid, "?"), tid, int(th["_nstid"]))
    if int(dt) == 0:
        print(line, "no dtape thread"); continue
    x = dt["xnu_thread"]
    st = int(x["state"])
    nm = dt["name"]
    try:
        nm = nm.string() if int(nm) else ""
    except Exception:
        nm = ""
    line += " name=%s state=0x%x ws=%d event=0x%x waitq=%s" % (nm, st, int(dt["waiting_suspended"]), int(x["wait_event"]), x["waitq"])
    try:
        obj = x["saved"]["receive"]["object"]
        line += " recv_obj=%s" % obj
        if int(obj) and (st & 1):
            port = obj.cast(gdb.lookup_type("struct ipc_port").pointer())
            mq = port["ip_messages"]["data"]["port"]
            if int(port["ip_object"]["io_bits"]) & 0x7fff0000:
                line += " port-set receive"
            else:
                line += " msgcount=%s" % mq["msgcount"]
    except Exception as e:
        line += " (recv: %s)" % e
    pc = th["_pendingCall"]["_M_ptr"]
    ac = th["_activeCall"]["_M_ptr"]
    line += " pending=%s active=%s" % (pc.dynamic_type if int(pc) else 0, ac.dynamic_type if int(ac) else 0)
    print(line)
