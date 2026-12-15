# gdb -x dsmsg.py, env PORTS (hex addrs): print each queued message (id, reply port, size) on those ports; and the
# active call type and wait of the threads in WC_TIDS.
import gdb, os
gdb.execute("set print object on")
port_t = gdb.lookup_type("struct ipc_port").pointer()
for a in os.environ["PORTS"].split():
    p = gdb.Value(int(a, 16)).cast(port_t)
    mq = p["ip_messages"]["data"]["port"]
    k = mq["messages"]["ikmq_base"]
    first = int(k)
    n = 0
    while int(k) and n < 5:
        try:
            h = k["ikm_header"]
        except gdb.error:
            h = None
        if h is not None and int(h):
            print("port %s msg id %d bits 0x%x size %d remote(reply) 0x%x local 0x%x" % (a, int(h["msgh_id"]), int(h["msgh_bits"]), int(h["msgh_size"]), int(h["msgh_remote_port"]), int(h["msgh_local_port"])))
        else:
            print("port %s kmsg %s (fields: %s)" % (a, k, [f.name for f in k.dereference().type.fields()]))
        k = k["ikm_next"]
        n += 1
        if int(k) == first:
            break
for a in os.environ.get("SYMS", "").split():
    print(a, gdb.execute("info symbol 0x%s" % a, to_string=True).strip())
