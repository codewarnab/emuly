import os
os.chdir("/workspaces/oss/x86sim/external/darling/src/external/darlingserver")
p = "duct-tape/src/stubs.c"
s = open(p).read()
BS = chr(92)
old = ('\tprintf("darlingserver duct-tape panic: ");\n\tvprintf(message, args);\n\tva_end(args);\n')
new = ('\t// x86Sim: stdout is /dev/null once darlingserver runs as a daemon; also write the panic to dserver.log\n'
       '\tchar x86sim_msg[512];\n\tva_list x86sim_args;\n\tva_copy(x86sim_args, args);\n'
       '\tvsnprintf(x86sim_msg, sizeof(x86sim_msg), message, x86sim_args);\n\tva_end(x86sim_args);\n'
       '\tdtape_log_error("duct-tape panic: %s", x86sim_msg);\n' + old)
if "x86sim_msg" not in s:
    assert old in s
    s = s.replace(old, new, 1)
    if "#include <stdio.h>" not in s:
        s = "#include <stdio.h>\n" + s
    open(p, "w").write(s)
print("ok")
