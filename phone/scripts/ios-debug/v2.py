import os
os.chdir("/workspaces/oss/x86sim/external/darling/src/external/darlingserver")
p = "duct-tape/xnu/osfmk/kern/sync_sema.c"
s = open(p).read()
BS = chr(92)
old = '\tdefault:\n\t\tpanic("semaphore_block' + BS + 'n");'
new = ('#ifdef __DARLING__\n\tcase THREAD_WAITING:\n'
       '\t\t// x86Sim: darlingserver can resume a waiting thread that nobody woke (a stray resume), so thread_block()\n'
       '\t\t// returns THREAD_WAITING. Take the thread off the wait queue and report an interrupt; callers retry.\n'
       '\t\tclear_wait(current_thread(), THREAD_INTERRUPTED);\n\t\treturn KERN_ABORTED;\n#endif\n\n' + old)
assert old in s
if "x86Sim: darlingserver can resume" not in s:
    s = s.replace(old, new, 1)
    open(p, "w").write(s)
print("ok")
