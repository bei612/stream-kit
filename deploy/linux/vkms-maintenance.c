/* Manage the two display pipelines owned by stream-kit-vkms.service. */
#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <sys/stat.h>

#define DEVICE "/sys/kernel/config/vkms/stream-kit-maintenance"
#define ENABLED DEVICE "/enabled"
#define OUTPUT_COUNT 2

struct pipeline {
    char plane[128];
    char crtc[128];
    char encoder[128];
    char connector[128];
    char plane_type[144];
    char connector_status[144];
    char plane_crtc[160];
    char encoder_crtc[160];
    char connector_encoder[160];
};

static struct pipeline describe_pipeline(unsigned int output)
{
    struct pipeline pipeline;
    snprintf(pipeline.plane, sizeof pipeline.plane, DEVICE "/planes/plane%u", output);
    snprintf(pipeline.crtc, sizeof pipeline.crtc, DEVICE "/crtcs/crtc%u", output);
    snprintf(pipeline.encoder, sizeof pipeline.encoder, DEVICE "/encoders/encoder%u", output);
    snprintf(pipeline.connector, sizeof pipeline.connector, DEVICE "/connectors/output%u", output);
    snprintf(pipeline.plane_type, sizeof pipeline.plane_type, "%s/type", pipeline.plane);
    snprintf(pipeline.connector_status, sizeof pipeline.connector_status, "%s/status", pipeline.connector);
    snprintf(pipeline.plane_crtc, sizeof pipeline.plane_crtc, "%s/possible_crtcs/crtc%u", pipeline.plane, output);
    snprintf(pipeline.encoder_crtc, sizeof pipeline.encoder_crtc, "%s/possible_crtcs/crtc%u", pipeline.encoder, output);
    snprintf(pipeline.connector_encoder, sizeof pipeline.connector_encoder, "%s/possible_encoders/encoder%u", pipeline.connector, output);
    return pipeline;
}

static bool report_error(const char *operation, const char *path)
{
    fprintf(stderr, "%s %s: %s\n", operation, path, strerror(errno));
    return false;
}

static bool write_attribute(const char *path, const char *value)
{
    int fd = open(path, O_WRONLY | O_CLOEXEC);
    if (fd == -1)
        return report_error("open", path);

    const size_t length = strlen(value);
    ssize_t written = write(fd, value, length);
    bool success = true;
    if (written < 0)
        success = report_error("write", path);
    else if ((size_t)written != length) {
        errno = EIO;
        success = report_error("write", path);
    }
    if (close(fd) == -1)
        success = report_error("close", path);
    return success;
}

static bool make_directory(const char *path)
{
    return mkdir(path, 0755) == 0 || report_error("mkdir", path);
}

static bool link_pipeline(const char *target, const char *path)
{
    return symlink(target, path) == 0 || report_error("symlink", path);
}

static bool configure_pipeline(unsigned int output)
{
    struct pipeline pipeline = describe_pipeline(output);
    return make_directory(pipeline.crtc)
        && make_directory(pipeline.plane)
        && make_directory(pipeline.encoder)
        && make_directory(pipeline.connector)
        && write_attribute(pipeline.plane_type, "1\n")
        && write_attribute(pipeline.connector_status, "1\n")
        && link_pipeline(pipeline.crtc, pipeline.plane_crtc)
        && link_pipeline(pipeline.crtc, pipeline.encoder_crtc)
        && link_pipeline(pipeline.encoder, pipeline.connector_encoder);
}

static bool remove_entry(const char *path, bool directory)
{
    int result = directory ? rmdir(path) : unlink(path);
    return result == 0 || errno == ENOENT || report_error(directory ? "rmdir" : "unlink", path);
}

static bool remove_device(void)
{
    if (access(DEVICE, F_OK) == -1)
        return errno == ENOENT || report_error("access", DEVICE);
    if (!write_attribute(ENABLED, "0\n"))
        return false;

    bool success = true;
    for (unsigned int output = 0; output < OUTPUT_COUNT; ++output) {
        struct pipeline pipeline = describe_pipeline(output);
        success = remove_entry(pipeline.connector_encoder, false) && success;
        success = remove_entry(pipeline.encoder_crtc, false) && success;
        success = remove_entry(pipeline.plane_crtc, false) && success;
        success = remove_entry(pipeline.connector, true) && success;
        success = remove_entry(pipeline.encoder, true) && success;
        success = remove_entry(pipeline.plane, true) && success;
        success = remove_entry(pipeline.crtc, true) && success;
    }
    return remove_entry(DEVICE, true) && success;
}

static bool start_device(void)
{
    if (mkdir(DEVICE, 0755) == -1)
        return report_error("mkdir", DEVICE);

    for (unsigned int output = 0; output < OUTPUT_COUNT; ++output) {
        if (!configure_pipeline(output)) {
            remove_device();
            return false;
        }
    }
    if (write_attribute(ENABLED, "1\n"))
        return true;
    remove_device();
    return false;
}

int main(int argc, char **argv)
{
    if (argc == 2) {
        if (strcmp(argv[1], "start") == 0)
            return start_device() ? 0 : 1;
        if (strcmp(argv[1], "stop") == 0)
            return remove_device() ? 0 : 1;
    }
    fprintf(stderr, "Usage: %s start|stop\n", argv[0]);
    return 2;
}
