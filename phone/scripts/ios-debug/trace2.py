"""Add temporary reply lifecycle logs. Run only in the iOS build codespace.

These logs help find a missing reply. Do not put them in the release patch.
The source must already have the trace1 reply fields.
"""
from pathlib import Path

root = Path('/workspaces/oss/x86sim/external/darling/src/external/darlingserver')
ipc = root / 'duct-tape/xnu/osfmk/ipc'


def edit(name, old, new):
    path = ipc / name
    text = path.read_text()
    if new in text:
        return
    if text.count(old) != 1:
        raise RuntimeError(f'{name}: expected one match for {old[:60]!r}')
    path.write_text(text.replace(old, new, 1))


for name in ('ipc_kmsg.c', 'ipc_right.c', 'ipc_port.c', 'ipc_notify.c'):
    edit(name, '#include <ipc/ipc_port.h>',
         '#include <ipc/ipc_port.h>\n#include <darlingserver/duct-tape/log.h>')

helper = '''// Temporary x86Sim reply lifecycle trace. Remove before release.
static void x86sim_trace_msg(const char* event, ipc_kmsg_t kmsg) {
    mach_msg_header_t* h = kmsg->ikm_header;
    ipc_port_t d = h->msgh_remote_port;
    ipc_port_t r = h->msgh_local_port;
    if ((IP_VALID(d) && d->ip_specialreply) || (IP_VALID(r) && r->ip_specialreply)) {
        dtape_log_error("x86sim-ipc %s kmsg=%p id=%d bits=0x%x dest=%p reply=%p", event, kmsg, h->msgh_id, h->msgh_bits, d, r);
    }
}

'''
edit('ipc_kmsg.c', 'void\nipc_kmsg_destroy(\n', helper + 'void\nipc_kmsg_destroy(\n')
edit('ipc_kmsg.c', 'ipc_kmsg_t      kmsg)\n{\n\t/*\n\t *\tDestroying a message',
     'ipc_kmsg_t      kmsg)\n{\n\tx86sim_trace_msg("destroy", kmsg);\n\t/*\n\t *\tDestroying a message')
edit('ipc_kmsg.c', '\tboolean_t kernel_reply = FALSE;\n',
     '\tboolean_t kernel_reply = FALSE;\n\tx86sim_trace_msg("send", kmsg);\n')
edit('ipc_kmsg.c', '\t\trp->x86sim_req_seq = __atomic_add_fetch(&x86sim_seq, 1, __ATOMIC_RELAXED);\n',
     '\t\trp->x86sim_req_seq = __atomic_add_fetch(&x86sim_seq, 1, __ATOMIC_RELAXED);\n\t\tx86sim_trace_msg("created", kmsg);\n')
edit('ipc_kmsg.c', '\tmach_msg_bits_t mbits = msg->msgh_bits;\n\tipc_port_t dest = msg->msgh_remote_port;\n',
     '\tmach_msg_bits_t mbits = msg->msgh_bits;\n\tipc_port_t dest = msg->msgh_remote_port;\n\tx86sim_trace_msg("copyout", kmsg);\n')
edit('ipc_right.c', '\tcase MACH_MSG_TYPE_PORT_SEND_ONCE:\n\n\t\tassert(IE_BITS_TYPE(bits) == MACH_PORT_TYPE_NONE);',
     '\tcase MACH_MSG_TYPE_PORT_SEND_ONCE:\n\n\t\tif (port->ip_specialreply) {\n\t\t\tdtape_log_error("x86sim-ipc right-copyout port=%p space=%p name=0x%x", port, space, name);\n\t\t}\n\t\tassert(IE_BITS_TYPE(bits) == MACH_PORT_TYPE_NONE);')
edit('ipc_port.c', '\tport->ip_sorights--;\n\n\tip_unlock(port);\n\tip_release(port);\n}',
     '\tif (port->ip_specialreply) {\n\t\tdtape_log_error("x86sim-ipc release-sonce port=%p count=%u", port, port->ip_sorights);\n\t}\n\tport->ip_sorights--;\n\n\tip_unlock(port);\n\tip_release(port);\n}')
edit('ipc_notify.c', '\t(void)mach_notify_send_once(port);',
     '\tif (IP_VALID(port) && port->ip_specialreply) {\n\t\tdtape_log_error("x86sim-ipc notify-sonce port=%p", port);\n\t}\n\t(void)mach_notify_send_once(port);')
print('Reply lifecycle trace added. Do not ship these changes.')
