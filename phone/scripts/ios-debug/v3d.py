import os, re
os.chdir("/workspaces/oss/x86sim/external/darling/src/external/darlingserver")
T = "duct-tape/src/thread.c"
s = open(T).read()

# 1. mark uninterruptible waits as XNU does (Darling dropped TH_UNINT here)
old = "\t\tthread->state = TH_WAIT;\n\t\tthread->at_safe_point = at_safe_point;"
new = ("\t\t// x86Sim: as XNU does, an uninterruptible wait has TH_UNINT; a stray resume must not end it (see\n"
       "\t\t// x86sim_end_stray_wait()), and clear_wait(THREAD_INTERRUPTED) must not either\n"
       "\t\tthread->state = (interruptible == THREAD_UNINT) ? (TH_WAIT | TH_UNINT) : TH_WAIT;\n"
       "\t\tthread->at_safe_point = at_safe_point;")
if "(TH_WAIT | TH_UNINT) : TH_WAIT" not in s:
    assert old in s, "mark"
    s = s.replace(old, new, 1)

# 2. stray wait: interruptible -> interrupted; uninterruptible -> suspend again
start = s.index("static wait_result_t x86sim_end_stray_wait(dtape_thread_t* thread) {")
end = s.index("\n}\n", start) + 3
fn = r'''static void thread_continuation_callback(void* context);

static wait_result_t x86sim_end_stray_wait(dtape_thread_t* thread, bool with_continuation) {
	for (;;) {
		thread_lock(&thread->xnu_thread);
		int state = thread->xnu_thread.state;
		if (!(state & TH_WAIT)) {
			wait_result_t wr = thread->xnu_thread.wait_result;
			thread_unlock(&thread->xnu_thread);
			return wr;
		}
		x86sim_stray_log(thread);
		if (state & TH_UNINT) {
			// XNU never ends an uninterruptible wait early, and its callers (mpsc daemons, ...) assert that the
			// wait ended for real. Wait again, with the same wake-lock handshake as thread_block_parameter().
			libsimple_lock_lock(&thread->wake_lock);
			thread_unlock(&thread->xnu_thread);
			thread->last_resume_src = 0;
			dtape_hooks->thread_suspend(thread->context, with_continuation ? thread_continuation_callback : NULL, thread, &thread->wake_lock);
			continue; // with a continuation, a resume starts thread_continuation_callback() again instead
		}
		thread_unlock(&thread->xnu_thread);
		// takes us off the wait queue; fails harmlessly if a real wakeup raced in
		clear_wait(&thread->xnu_thread, THREAD_INTERRUPTED);
	}
}
'''
s = s[:start] + fn + s[end:]
s = s.replace("wait_result = x86sim_end_stray_wait(thread);", "wait_result = x86sim_end_stray_wait(thread, true);", 1)
s = s.replace("wait_result_t wait_result = x86sim_end_stray_wait(thread);",
              "wait_result_t wait_result = x86sim_end_stray_wait(thread, continuation != NULL);", 1)
assert "x86sim_end_stray_wait(thread)" not in s
open(T, "w").write(s)
print("ok")
