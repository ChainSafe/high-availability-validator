/* Test-only transport: bypass the native addon's 16 KiB bridge writes. */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <linux/vm_sockets.h>
#include <sys/time.h>
#include <unistd.h>

#define MAGIC 0x4e495452U
#define LIMIT (8U * 1024 * 1024)
static atomic_uint active;

static unsigned char pattern(uint32_t i, uint32_t seed) {
    return (unsigned char)(seed + i + (i >> 8) * 13 + (i >> 16) * 71 + (i >> 24) * 19);
}

static int receive(int fd, void *data, size_t length) {
    size_t done = 0;
    while (done < length) {
        ssize_t n = recv(fd, (char *)data + done, length - done, 0);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return -1;
        done += (size_t)n;
    }
    return 0;
}

static int transmit(int fd, const void *data, size_t length, ssize_t *first, unsigned *calls) {
    size_t done = 0;
    while (done < length) {
        /* First call deliberately contains the entire payload, including multi-MiB tests. */
        ssize_t n = send(fd, (const char *)data + done, length - done, MSG_NOSIGNAL);
        if ((*calls)++ == 0) *first = n;
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return -1;
        done += (size_t)n;
    }
    return 0;
}

static void *connection(void *arg) {
    int fd = (int)(intptr_t)arg;
    struct timeval timeout = {.tv_sec = 5};
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
    uint32_t request[4];
    unsigned char *bytes = NULL;
    if (receive(fd, request, sizeof(request))) goto end;
    uint32_t magic = ntohl(request[0]), op = ntohl(request[1]), n = ntohl(request[2]), seed = ntohl(request[3]);
    if (magic != MAGIC || (op != 1 && op != 2) || n > LIMIT) goto end;
    bytes = malloc(n ? n : 1);
    if (!bytes) goto end;
    uint32_t mismatches = 0;
    if (op == 2 && receive(fd, bytes, n)) goto end;
    for (uint32_t i = 0; i < n; i++) {
        if (op == 1) bytes[i] = pattern(i, seed);
        else if (bytes[i] != pattern(i, seed)) mismatches++;
    }
    uint32_t response[] = {htonl(MAGIC), htonl(op), htonl(n), htonl(mismatches)};
    ssize_t first = 0;
    unsigned calls = 0;
    if (transmit(fd, response, sizeof(response), &first, &calls)) goto end;
    calls = 0;
    first = 0;
    int result = op == 1 ? transmit(fd, bytes, n, &first, &calls) : 0;
    printf("{\"op\":%u,\"bytes\":%u,\"seed\":%u,\"mismatches\":%u,\"firstSend\":%zd,\"sendCalls\":%u,\"result\":%d}\n",
           op, n, seed, mismatches, first, calls, result);
    fflush(stdout);
end:
    free(bytes);
    close(fd);
    atomic_fetch_sub(&active, 1);
    return NULL;
}

int main(void) {
    int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) { perror("socket"); return 1; }
    struct sockaddr_vm address = {.svm_family = AF_VSOCK, .svm_cid = VMADDR_CID_ANY, .svm_port = 9001};
    if (bind(fd, (struct sockaddr *)&address, sizeof(address)) || listen(fd, 128)) {
        perror("bind/listen"); close(fd); return 1;
    }
    puts("raw AF_VSOCK ready on 9001; maximum 64 workers; per-I/O timeout 5 seconds");
    fflush(stdout);
    for (;;) {
        int client = accept4(fd, NULL, NULL, SOCK_CLOEXEC);
        if (client < 0) { if (errno == EINTR) continue; perror("accept"); break; }
        if (atomic_fetch_add(&active, 1) >= 64) {
            atomic_fetch_sub(&active, 1); close(client); continue;
        }
        pthread_t thread;
        int result = pthread_create(&thread, NULL, connection, (void *)(intptr_t)client);
        if (result) { atomic_fetch_sub(&active, 1); close(client); }
        else pthread_detach(thread);
    }
    close(fd);
    return 1;
}
