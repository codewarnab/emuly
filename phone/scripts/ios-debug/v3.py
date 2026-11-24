import os
os.chdir("/workspaces/oss/x86sim/external/darling/src/external/darlingserver")

def sub(path, old, new, marker):
    s = open(path).read()
    if marker in s:
        return
    assert old in s, (path, old[:60])
    open(path, "w").write(s.replace(old, new, 1))

# 1. a resume-source code on each thread, for the log
sub("duct-tape/internal-include/darlingserver/duct-tape/thread.h",
    "\tdtape_mutex_link_t condvar_link;\n",
    "\tdtape_mutex_link_t condvar_link;\n"
    "\t// x86Sim (stray resume): which duct-tape path resumed this thread last (0: darlingserver C++ code)\n"
    "\tint last_resume_src;\n",
    "last_resume_src")

T = "duct-tape/src/thread.c"
s = open(T).read()
if "x86sim_stray_" not in s:
    # helpers at top (after includes): counter, log, fault injection
    first_fn = s.index("\nvoid dtape_thread_init") if "\nvoid dtape_thread_init" in s else None
    helpers = r'''
// x86Sim (stray resume): darlingserver resumes a microthread for many reasons (a new call, an s2c reply, a signal,
// thread_release()). A resume that reaches a thread in an XNU wait that nobody ended made thread_block() return with
// TH_WAIT still set and wait_result THREAD_WAITING, and XNU callers panic on that result ("semaphore_block",
// ipc_mqueue "strange wait_result"). We now end such a wait as interrupted, which every XNU caller handles, and count it.
#include <stdlib.h>
static unsigned long x86sim_stray_count;
static unsigned int x86sim_fi_every = (unsigned int)-1;

static void x86sim_stray_log(dtape_thread_t* thread) {
	unsigned long n = __atomic_add_fetch(&x86sim_stray_count, 1, __ATOMIC_RELAXED);
	if (n <= 20 || n % 1000 == 0) {
		dtape_log_warning("x86sim: stray resume #%lu ended a wait (resume source %d)", n, thread->last_resume_src);
	}
}

// fault injection for tests: DSERVER_FI_STRAY=N makes 1 in N waits return at once, as a stray resume does
static bool x86sim_fi_hit(void) {
	unsigned int every = __atomic_load_n(&x86sim_fi_every, __ATOMIC_RELAXED);
	if (every == (unsigned int)-1) {
		const char* v = getenv("DSERVER_FI_STRAY");
		every = v ? (unsigned int)atoi(v) : 0;
		__atomic_store_n(&x86sim_fi_every, every, __ATOMIC_RELAXED);
		if (every) {
			dtape_log_warning("x86sim: fault injection on, 1 stray resume in %u waits", every);
		}
	}
	if (!every) {
		return false;
	}
	static unsigned long ctr;
	return __atomic_add_fetch(&ctr, 1, __ATOMIC_RELAXED) % every == 0;
}

static wait_result_t x86sim_end_stray_wait(dtape_thread_t* thread) {
	thread_lock(&thread->xnu_thread);
	bool stray = thread->xnu_thread.state & TH_WAIT;
	thread_unlock(&thread->xnu_thread);
	if (stray) {
		x86sim_stray_log(thread);
		// takes us off the wait queue; fails harmlessly if a real wakeup raced in
		clear_wait(&thread->xnu_thread, THREAD_INTERRUPTED);
	}
	thread_lock(&thread->xnu_thread);
	wait_result_t wr = thread->xnu_thread.wait_result;
	thread_unlock(&thread->xnu_thread);
	return wr;
}
'''
    # insert helpers before thread_continuation_callback definition
    anchor = "static void thread_continuation_callback"
    if anchor not in s:
        anchor = "wait_result_t thread_block_parameter("
    i = s.index(anchor)
    s = s[:i] + helpers.lstrip("\n") + "\n" + s[i:]

    # continuation callback: end stray wait before reading wait_result
    old = """	thread_lock(&thread->xnu_thread);
	continuation = thread->xnu_thread.continuation;
	thread->xnu_thread.continuation = NULL;

	parameter = thread->xnu_thread.parameter;
	thread->xnu_thread.parameter = NULL;

	wait_result = thread->xnu_thread.wait_result;
	thread_unlock(&thread->xnu_thread);
"""
    new = """	wait_result = x86sim_end_stray_wait(thread);

	thread_lock(&thread->xnu_thread);
	continuation = thread->xnu_thread.continuation;
	thread->xnu_thread.continuation = NULL;

	parameter = thread->xnu_thread.parameter;
	thread->xnu_thread.parameter = NULL;
	thread_unlock(&thread->xnu_thread);
"""
    assert old in s, "cont"
    s = s.replace(old, new, 1)

    old = """	if (waiting) {
		dtape_hooks->thread_suspend(thread->context, continuation ? thread_continuation_callback : NULL, thread, &thread->wake_lock);
	}

	thread_lock(&thread->xnu_thread);
	wait_result_t wait_result = thread->xnu_thread.wait_result;
	thread_unlock(&thread->xnu_thread);
"""
    new = """	if (waiting && x86sim_fi_hit()) {
		// fault injection: act as if a stray resume came at once
		libsimple_lock_unlock(&thread->wake_lock);
	} else if (waiting) {
		thread->last_resume_src = 0;
		dtape_hooks->thread_suspend(thread->context, continuation ? thread_continuation_callback : NULL, thread, &thread->wake_lock);
	}

	wait_result_t wait_result = x86sim_end_stray_wait(thread);
"""
    assert old in s, "block"
    s = s.replace(old, new, 1)

    # resume sources
    old = """	libsimple_lock_lock(&thread->wake_lock);
	dtape_hooks->thread_resume(thread->context);
	libsimple_lock_unlock(&thread->wake_lock);
	return TRUE;"""
    assert old in s, "unblock"
    s = s.replace(old, """	libsimple_lock_lock(&thread->wake_lock);
	thread->last_resume_src = 1;
	dtape_hooks->thread_resume(thread->context);
	libsimple_lock_unlock(&thread->wake_lock);
	return TRUE;""", 1)

    # 2. thread_release: resume only a thread that waits in the user-suspend wait
    old = """	libsimple_lock_lock(&thread->wake_lock);
	xthread->suspend_count--;
	dtape_hooks->thread_resume(thread->context);
	libsimple_lock_unlock(&thread->wake_lock);"""
    assert old in s, "release"
    s = s.replace(old, """	libsimple_lock_lock(&thread->wake_lock);
	xthread->suspend_count--;
	// x86Sim (stray resume): a thread that is not in dtape_thread_wait_while_user_suspended() (for example one blocked
	// in an XNU wait, or one not yet at its check, which reads suspend_count under this lock) must not be resumed here:
	// that resume ended an unrelated wait. JSC's GC suspends and resumes threads many times each second.
	if (__atomic_load_n(&thread->waiting_suspended, __ATOMIC_SEQ_CST)) {
		thread->last_resume_src = 2;
		dtape_hooks->thread_resume(thread->context);
	}
	libsimple_lock_unlock(&thread->wake_lock);""", 1)
    open(T, "w").write(s)

sub("duct-tape/src/condvar.c",
    "\t\tdtape_thread_t* thread = __container_of(link, dtape_thread_t, condvar_link);\n\t\tdtape_hooks->thread_resume(thread->context);",
    "\t\tdtape_thread_t* thread = __container_of(link, dtape_thread_t, condvar_link);\n\t\tthread->last_resume_src = 3;\n\t\tdtape_hooks->thread_resume(thread->context);",
    "last_resume_src = 3")
sub("duct-tape/src/locks.c",
    "\tdtape_thread_t* thread = __container_of(link, dtape_thread_t, mutex_link);\n\tdtape_hooks->thread_resume(thread->context);",
    "\tdtape_thread_t* thread = __container_of(link, dtape_thread_t, mutex_link);\n\tthread->last_resume_src = 4;\n\tdtape_hooks->thread_resume(thread->context);",
    "last_resume_src = 4")
print("ok")
