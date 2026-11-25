// Test-only PID 1. Runs under the built kernel, never inside a release EIF.
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <unistd.h>

static int exists(const char *path) {
  struct stat st;
  return stat(path, &st) == 0;
}

static void fail(const char *step) {
  perror(step);
  puts("BOOT_FAILED");
  fflush(stdout);
  reboot(RB_POWER_OFF);
  _exit(1);
}

static void mount_fs(const char *name, const char *path) {
  if (mkdir(path, 0755) != 0 && errno != EEXIST) fail("mkdir");
  if (mount(name, path, name, 0, NULL) != 0) fail(path);
}

// AWS init exits on any failure here, which ends the enclave (aws-nitro-enclaves-sdk-bootstrap
// init/init.c: `ops` and `init_cgroups`). The same mounts, so a kernel that cannot serve them
// fails this test instead of the first boot on hardware.
static void mount_like_aws_init(void) {
  const int flags = MS_NODEV | MS_NOSUID | MS_NOEXEC;
  if (mkdir("/dev/shm", 0755) != 0) fail("mkdir /dev/shm");
  if (mount("shm", "/dev/shm", "tmpfs", flags, NULL) != 0) fail("/dev/shm");
  if (mkdir("/dev/pts", 0755) != 0) fail("mkdir /dev/pts");
  if (mount("devpts", "/dev/pts", "devpts", MS_NOSUID | MS_NOEXEC, NULL) != 0) fail("/dev/pts");
  if (mount("cgroup_root", "/sys/fs/cgroup", "tmpfs", flags, "mode=0755") != 0) fail("/sys/fs/cgroup");

  // Every enabled controller as its own cgroup v1 hierarchy
  FILE *controllers = fopen("/proc/cgroups", "r");
  if (controllers == NULL) fail("/proc/cgroups");
  int header;
  do {
    header = fgetc(controllers);
  } while (header != EOF && header != '\n');
  static const char base[] = "/sys/fs/cgroup/";
  int mounted = 0;
  for (int line = 0; line < 64; line++) {
    char path[sizeof(base) + 64];
    char *name = path + sizeof(base) - 1;
    int hierarchy, groups, enabled;
    int fields = fscanf(controllers, "%64s %d %d %d\n", name, &hierarchy, &groups, &enabled);
    if (fields == EOF) break;
    if (fields != 4) {
      errno = EINVAL;
      fail("/proc/cgroups format");
    }
    if (!enabled) continue;
    memcpy(path, base, sizeof(base) - 1);
    if (mkdir(path, 0755) != 0) fail(path);
    if (mount(name, path, "cgroup", flags, name) != 0) fail(path);
    mounted++;
  }
  fclose(controllers);
  if (mounted == 0) {
    errno = ENOENT;
    fail("cgroup controllers");
  }
  printf("AWS_INIT_MOUNTS ok cgroups=%d\n", mounted);
}

#ifdef TEST_NODE
static void run_node(const char *root, const char *major) {
  fflush(stdout);
  pid_t pid = fork();
  if (pid < 0) fail("fork");
  if (pid == 0) {
    if (chroot(root) != 0 || chdir("/") != 0) {
      perror("chroot");
      _exit(1);
    }
    mount_fs("proc", "/proc");
    mount_fs("devtmpfs", "/dev");
    execl("/node", "node", "/node.mjs", major, (char *)NULL);
    perror("exec node");
    _exit(1);
  }
  int status;
  while (waitpid(pid, &status, 0) < 0) {
    if (errno != EINTR) fail("waitpid");
  }
  if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) fail("Node test");
}
#endif

int main(void) {
  mount_fs("devtmpfs", "/dev");
  int console = open("/dev/console", O_RDWR);
  if (console < 0) fail("console");
  for (int fd = 0; fd <= 2; fd++) {
    if (dup2(console, fd) < 0) fail("dup2");
  }
  if (console > 2) close(console);
  mount_fs("proc", "/proc");
  mount_fs("sysfs", "/sys");

  struct utsname name;
  if (uname(&name) != 0) fail("uname");
  printf("KERNEL %s %s\n", name.release, name.machine);

  // QEMU has no NSM device: this checks driver registration, not attestation.
  if (!exists("/sys/bus/virtio/drivers/nsm")) fail("NSM driver");
  puts("NSM_DRIVER ok");
  int vsock = socket(AF_VSOCK, SOCK_STREAM, 0);
  if (vsock < 0) fail("AF_VSOCK");
  close(vsock);
  puts("VSOCK ok");
  if (exists("/proc/modules")) fail("modules enabled");
  puts("MODULES disabled");
  // QEMU attaches a virtio-mmio device: found from the command line on x86_64, the device
  // tree on aarch64. Nitro presents vsock and the NSM the same way.
  if (!exists("/sys/bus/virtio/devices/virtio0")) {
    errno = ENODEV;
    fail("virtio-mmio device not found");
  }
  puts("VIRTIO_MMIO ok");
  mount_like_aws_init();

#ifdef TEST_NODE
  run_node("/node26", "26");
  run_node("/node24", "24");
#endif
  puts("BOOT_OK");
  fflush(stdout);
  sync();
  reboot(RB_POWER_OFF);
  return 1;
}
