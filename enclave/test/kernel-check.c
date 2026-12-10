/* Diagnostic only: run after AWS init and before Node, on both kernel variants. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <sys/mount.h>
#include <sys/random.h>
#include <time.h>
#include <unistd.h>

static double seconds(clockid_t clock) {
    struct timespec ts;
    if (clock_gettime(clock, &ts)) return -1;
    return ts.tv_sec + ts.tv_nsec / 1e9;
}

int main(void) {
    int log = open("/dev/kmsg", O_WRONLY | O_CLOEXEC);
    if (log >= 0) {
        const char marker[] = "<6>nitro-hardware: diagnostic userspace started\n";
        if (write(log, marker, sizeof(marker) - 1) < 0) perror("kmsg marker");
        close(log);
    }
    double start = seconds(CLOCK_MONOTONIC);
    double realtime = seconds(CLOCK_REALTIME);
    unsigned char bytes[32];
    errno = 0;
    ssize_t ready = getrandom(bytes, sizeof(bytes), GRND_NONBLOCK);
    int ready_errno = errno;
    /* A genuine blocking getrandom(), bounded by a process alarm. */
    alarm(10);
    errno = 0;
    ssize_t blocking = getrandom(bytes, sizeof(bytes), 0);
    int blocking_errno = errno;
    alarm(0);
    double end = seconds(CLOCK_MONOTONIC);
    errno = 0;
    int mounted = mount("securityfs", "/sys/kernel/security", "securityfs", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL);
    int mount_errno = errno;
    FILE *output = fopen("/tmp/kernel-facts.json", "w");
    if (!output) return 1;
    fprintf(output, "{\"userspaceMonotonicS\":%.9f,\"realtimeS\":%.9f,\"getrandomNonblockBytes\":%zd,\"getrandomNonblockErrno\":%d,\"getrandomBytes\":%zd,\"getrandomErrno\":%d,\"getrandomElapsedMs\":%.6f,\"securityfsMount\":%d,\"securityfsErrno\":%d}\n",
            start, realtime, ready, ready_errno, blocking, blocking_errno, (end - start) * 1000, mounted, mount_errno);
    fclose(output);
    return 0;
}
