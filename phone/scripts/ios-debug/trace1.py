import os
os.chdir("/workspaces/oss/x86sim/external/darling/src/external/darlingserver/duct-tape/xnu/osfmk/ipc")
h = open("ipc_port.h").read()
old = "\tmach_port_rights_t ip_sorights;\n"
new = old + ("\t// x86Sim debug (Safari hang): the last request that made a send-once right to this port as its reply port\n"
             "\tvoid *x86sim_req_dest;\n\tint x86sim_req_id;\n\tunsigned int x86sim_req_seq;\n")
if "x86sim_req_dest" not in h:
    assert old in h
    h = h.replace(old, new, 1)
    open("ipc_port.h", "w").write(h)
k = open("ipc_kmsg.c").read()
old = "\tmsg->msgh_local_port = ip_object_to_port(reply_port);\n\n\t/* capture the qos value(s) for the kmsg */\n"
new = ("\tmsg->msgh_local_port = ip_object_to_port(reply_port);\n"
       "\tif (IO_VALID(reply_port)) {\n"
       "\t\tstatic unsigned int x86sim_seq;\n"
       "\t\tipc_port_t rp = ip_object_to_port(reply_port);\n"
       "\t\trp->x86sim_req_dest = (void *)dest_port;\n"
       "\t\trp->x86sim_req_id = msg->msgh_id;\n"
       "\t\trp->x86sim_req_seq = __atomic_add_fetch(&x86sim_seq, 1, __ATOMIC_RELAXED);\n"
       "\t}\n\n\t/* capture the qos value(s) for the kmsg */\n")
if "x86sim_req_dest" not in k:
    assert old in k
    k = k.replace(old, new, 1)
    open("ipc_kmsg.c", "w").write(k)
print("ok")
