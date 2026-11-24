import os
os.chdir("/workspaces/oss/x86sim/external/darling/src/external/darlingserver")
p = "src/darlingserver.cpp"
s = open(p).read()
old = "int main(int argc, char** argv) {\n"
new = old + ('\t// x86Sim: the Darling launcher clears the environment; a test can turn on fault injection with this file\n'
             '\tif (FILE* fi = fopen("/tmp/x86sim-fi-stray", "r")) {\n'
             '\t\tchar buf[32] = {0};\n'
             '\t\tif (fgets(buf, sizeof(buf), fi)) {\n'
             '\t\t\tsetenv("DSERVER_FI_STRAY", buf, 1);\n'
             '\t\t}\n'
             '\t\tfclose(fi);\n'
             '\t}\n')
if "x86sim-fi-stray" not in s:
    assert old in s
    s = s.replace(old, new, 1)
    open(p, "w").write(s)
print("ok")
