package com.openvolley.escoresheet;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.net.Inet4Address;
import java.net.InetAddress;

/**
 * The IPv4 gateway of the Wi-Fi this device is on: a scoreboard with its own
 * hotspot is that gateway (src/utils/boardMirror.js). A Wi-Fi without internet
 * counts too, so not only the active network is read.
 */
@CapacitorPlugin(name = "WifiGateway")
public class WifiGatewayPlugin extends Plugin {

    @PluginMethod
    public void get(PluginCall call) {
        JSObject result = new JSObject();
        result.put("address", gateway());
        call.resolve(result);
    }

    private String gateway() {
        ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return null;
        for (Network network : cm.getAllNetworks()) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            LinkProperties link = cm.getLinkProperties(network);
            if (caps == null || link == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) continue;
            for (RouteInfo route : link.getRoutes()) {
                InetAddress address = route.getGateway();
                if (route.isDefaultRoute() && address instanceof Inet4Address && !address.isAnyLocalAddress()) {
                    return address.getHostAddress();
                }
            }
        }
        return null;
    }
}
