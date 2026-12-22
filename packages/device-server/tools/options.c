#include <libimobiledevice/libimobiledevice.h>
#include <libimobiledevice/lockdown.h>
#include <stdio.h>
#include <string.h>

static const char *wifi_domain = "com.apple.mobile.wireless_lockdown";
static const char *wifi_key = "EnableWifiConnections";

static int read_flag(lockdownd_client_t client, const char *domain, const char *key) {
    plist_t value = NULL;
    int flag = -1;
    if (!lockdownd_get_value(client, domain, key, &value) && value && plist_get_node_type(value) == PLIST_BOOLEAN) {
        uint8_t on = 0;
        plist_get_bool_val(value, &on);
        flag = on != 0;
    }
    plist_free(value);
    return flag;
}

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    int wireless = !strcmp(argv[2], "wifi");
    int enable = !strcmp(argv[3], "enable-wifi");
    if ((!enable && strcmp(argv[3], "status")) || (wireless && enable)) return 2;
    idevice_t device = NULL;
    lockdownd_client_t client = NULL;
    int result = 1;
    if (idevice_new_with_options(&device, argv[1], wireless ? IDEVICE_LOOKUP_NETWORK : IDEVICE_LOOKUP_USBMUX)) goto out;
    if (lockdownd_client_new_with_handshake(device, &client, "FUTO Devices")) goto out;
    if (enable) {
        plist_t on = plist_new_bool(1);
        lockdownd_error_t code = lockdownd_set_value(client, wifi_domain, wifi_key, on);
        if (code) goto out;
    }
    int wifi = read_flag(client, wifi_domain, wifi_key);
    int encrypted = read_flag(client, "com.apple.mobile.backup", "WillEncrypt");
    printf("%d %d\n", encrypted, wifi);
    result = enable && wifi != 1 ? 1 : 0;
out:
    if (client) lockdownd_client_free(client);
    if (device) idevice_free(device);
    return result;
}
