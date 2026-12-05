package com.paseowatch.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities

/**
 * Emits a callback ONLY when the active default network genuinely changes
 * (different network handle, transport type switch such as Wi-Fi <-> Cellular, or active network lost).
 * Ignores routine signal/bandwidth/IPv6/validation chatter while staying on the same Wi-Fi.
 * Socket failures on an unchanged network are handled by the coordinator's LAN circuit.
 */
internal class NetworkChangeWatcher(context: Context, private val changed: () -> Unit) {
    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private val lock = Any()
    private var activeHandle: Long? = null
    private var activeTransport: String? = null

    private fun transportKey(caps: NetworkCapabilities?): String {
        if (caps == null) return ""
        return buildString {
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) append("W")
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) append("C")
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) append("E")
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) append("V")
        }
    }

    private fun seedCurrentNetwork() {
        try {
            val current = manager.activeNetwork
            val caps = current?.let { manager.getNetworkCapabilities(it) }
            synchronized(lock) {
                activeHandle = current?.networkHandle
                activeTransport = transportKey(caps)
            }
        } catch (_: Throwable) {
            // Ignore on restricted environments.
        }
    }

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            val handle = network.networkHandle
            val transport = try {
                transportKey(manager.getNetworkCapabilities(network))
            } catch (_: Throwable) {
                ""
            }
            val shouldNotify = synchronized(lock) {
                val changedHandle = activeHandle != handle
                val changedTransport = transport.isNotEmpty() && activeTransport != null && activeTransport != transport
                activeHandle = handle
                if (transport.isNotEmpty()) activeTransport = transport
                changedHandle || changedTransport
            }
            if (shouldNotify) changed()
        }

        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
            val handle = network.networkHandle
            val transport = transportKey(caps)
            val shouldNotify = synchronized(lock) {
                val prevHandle = activeHandle
                val prevTransport = activeTransport
                if (prevHandle == null) {
                    activeHandle = handle
                    activeTransport = transport
                    false
                } else if (handle != prevHandle || (transport.isNotEmpty() && prevTransport != null && transport != prevTransport)) {
                    activeHandle = handle
                    activeTransport = transport
                    true
                } else {
                    false
                }
            }
            if (shouldNotify) changed()
        }

        override fun onLost(network: Network) {
            val handle = network.networkHandle
            val shouldNotify = synchronized(lock) {
                if (activeHandle == handle) {
                    activeHandle = null
                    activeTransport = null
                    true
                } else {
                    false
                }
            }
            if (shouldNotify) changed()
        }
    }

    fun start() {
        seedCurrentNetwork()
        try {
            manager.registerDefaultNetworkCallback(callback)
        } catch (_: Throwable) {
            // Ignore on restricted environments.
        }
    }

    fun stop() {
        try {
            manager.unregisterNetworkCallback(callback)
        } catch (_: Throwable) {
            // Ignore if not registered.
        }
    }
}
