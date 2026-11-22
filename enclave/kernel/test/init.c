// Boot check for the enclave kernel under QEMU. Runs as /init of a one-file ramdisk:
// prints one line per fact, then powers the machine off. Not part of any image.

#include <fcntl.h>
#include <stdio.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/utsname.h>
#include <unistd.h>

#ifndef AF_VSOCK
#define AF_VSOCK 40
#endif

static int exists(const char *path) {
  struct stat st;
  return stat(path, &st) == 0;
}

int main(void) {
  mkdir("/dev", 0755);
  mount("devtmpfs", "/dev", "devtmpfs", 0, NULL);
  int console = open("/dev/console", O_RDWR);
  if (console >= 0) {
    dup2(console, 0);
    dup2(console, 1);
    dup2(console, 2);
  }
  mkdir("/proc", 0555);
  mount("proc", "/proc", "proc", 0, NULL);
  mkdir("/sys", 0555);
  mount("sysfs", "/sys", "sysfs", 0, NULL);

  struct utsname name;
  if (uname(&name) == 0) printf("KERNEL %s %s\n", name.release, name.machine);

  // Built in, so the driver is registered although QEMU has no NSM device
  printf("NSM_DRIVER %s\n", exists("/sys/bus/virtio/drivers/nsm") ? "ok" : "missing");
  printf("VSOCK %s\n", socket(AF_VSOCK, SOCK_STREAM, 0) >= 0 ? "ok" : "missing");
  printf("MODULES %s\n", exists("/proc/modules") ? "enabled" : "disabled");
  printf("BOOT_OK\n");
  fflush(stdout);

  sync();
  reboot(RB_POWER_OFF);
  return 1;
}
