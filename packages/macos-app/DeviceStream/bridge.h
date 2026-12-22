#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <libimobiledevice/libimobiledevice.h>
#include <libimobiledevice/lockdown.h>
#include <libimobiledevice/mobilebackup2.h>
#include <libimobiledevice/notification_proxy.h>
#include <libimobiledevice/afc.h>
#include <libimobiledevice/installation_proxy.h>
#include <libimobiledevice/sbservices.h>
#include <libimobiledevice-glue/utils.h>
#include <plist/plist.h>
#define HAVE_PLIST_UNIX_DATE 1
#define TOOL_NAME "FUTO Devices"
#include "apple_info.h"

typedef struct {
    idevice_t device;
    afc_client_t afc;
    mobilebackup2_client_t client;
    uint64_t lock;
    int started;
} DeviceLink;

static void disconnect_device(DeviceLink *link) {
    if (link->client) mobilebackup2_client_free(link->client);
    if (link->lock) {
        afc_file_lock(link->afc, link->lock, AFC_LOCK_UN);
        afc_file_close(link->afc, link->lock);
    }
    if (link->started) do_post_notification(link->device, NP_SYNC_DID_FINISH);
    if (link->afc) afc_client_free(link->afc);
    if (link->device) idevice_free(link->device);
    free(link);
}

static int start_device(DeviceLink *s, const char *udid, int wireless, int full, char **bytes, uint32_t *size) {
    lockdownd_client_t ld = NULL;
    lockdownd_service_descriptor_t service = NULL;
    plist_t flag = NULL, info = NULL, options = NULL;
    double versions[] = {2.0, 2.1}, negotiated = 0;
    uint8_t enabled = 0;
    int result = -1;
    if (idevice_new_with_options(&s->device, udid, wireless ? IDEVICE_LOOKUP_NETWORK : IDEVICE_LOOKUP_USBMUX)) goto out;
    if (lockdownd_client_new_with_handshake(s->device, &ld, TOOL_NAME)) goto out;
    if (lockdownd_get_value(ld, "com.apple.mobile.backup", "WillEncrypt", &flag) || !flag || plist_get_node_type(flag) != PLIST_BOOLEAN) {
        result = -2;
        goto out;
    }
    plist_get_bool_val(flag, &enabled);
    if (!enabled) { result = -2; goto out; }
    if (lockdownd_start_service(ld, AFC_SERVICE_NAME, &service)) goto out;
    if (afc_client_new(s->device, service, &s->afc)) goto out;
    lockdownd_service_descriptor_free(service);
    service = NULL;
    if (lockdownd_start_service_with_escrow_bag(ld, MOBILEBACKUP2_SERVICE_NAME, &service)) goto out;
    if (mobilebackup2_client_new(s->device, service, &s->client)) goto out;
    lockdownd_client_free(ld);
    ld = NULL;
    if (mobilebackup2_version_exchange(s->client, versions, 2, &negotiated)) goto out;
    do_post_notification(s->device, NP_SYNC_WILL_START);
    s->started = 1;
    if (afc_file_open(s->afc, "/com.apple.itunes.lock_sync", AFC_FOPEN_RW, &s->lock)) goto out;
    do_post_notification(s->device, NP_SYNC_LOCK_REQUEST);
    for (int i=0; i<50; ++i) {
        int err = afc_file_lock(s->afc,s->lock,AFC_LOCK_EX);
        if (err==AFC_E_SUCCESS) break;
        if (err!=AFC_E_OP_WOULD_BLOCK || i==49) goto out;
        usleep(200000);
    }
    do_post_notification(s->device, NP_SYNC_DID_START);
    info = mobilebackup_factory_info_plist_new(udid,s->device,s->afc);
    if (!info) goto out;
    plist_to_bin(info, bytes, size);
    if (!*bytes || !*size) goto out;
    if (full) {
        options=plist_new_dict();
        plist_dict_set_item(options,"ForceFullBackup",plist_new_bool(1));
    }
    if (!mobilebackup2_send_request(s->client, "Backup", udid, udid, options)) result=0;
out:
    if (ld) lockdownd_client_free(ld);
    if (service) lockdownd_service_descriptor_free(service);
    plist_free(info);
    plist_free(options);
    plist_free(flag);
    return result;
}

static int receive_message(DeviceLink *s, char **out, uint32_t *size) {
    plist_t message = NULL;
    char *type = NULL;
    int code = mobilebackup2_receive_message(s->client, &message, &type);
    free(type);
    if (code == MOBILEBACKUP2_E_SUCCESS && message) plist_to_bin(message, out, size);
    plist_free(message);
    return code;
}

static int status_response(DeviceLink *s, int status, char *raw, uint32_t size) {
    plist_t obj=NULL;
    if (plist_from_bin(raw,size,&obj)!=PLIST_ERR_SUCCESS || !obj) return -1;
    const char *reason = status == -13 ? "Multi status" : status ? "Unsupported operation" : NULL;
    int code=mobilebackup2_send_status_response(s->client, status, reason, obj);
    plist_free(obj);
    return code;
}
