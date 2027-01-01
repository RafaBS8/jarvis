package app.jarvis.phone;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * Makes the computer look as if it were this phone. Connections to
 * 127.0.0.1:PORT here are passed on, byte for byte, to Jarvis on the computer.
 *
 * Android's browser only gives the microphone to pages that are encrypted or
 * come from the device itself. This makes Jarvis's page the second kind, and
 * keeps its address the same when the computer's changes, so the phone stays
 * paired.
 *
 * It also finds the computer: first where it was last time, then by asking the
 * whole network. No Android classes, so it can be tested anywhere.
 */
final class Tunnel {
    static final int PORT = 47871;
    static final int JARVIS_PORT = 8790;

    interface Listener {
        /** The computer was found. Called from a background thread. */
        void found(String host);
    }

    private final Listener listener;
    private volatile String host;
    private volatile boolean searching;
    private volatile boolean closed;
    private ServerSocket server;

    Tunnel(String lastHost, Listener listener) {
        this.host = lastHost;
        this.listener = listener;
    }

    void open() throws IOException {
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), PORT));
        background(new Runnable() {
            @Override public void run() {
                while (!closed) {
                    try {
                        final Socket phone = server.accept();
                        background(new Runnable() {
                            @Override public void run() { carry(phone); }
                        });
                    } catch (IOException e) {
                        if (closed) return;
                    }
                }
            }
        });
    }

    void close() {
        closed = true;
        try { server.close(); } catch (IOException | NullPointerException ignored) { }
    }

    /** Looks for the computer until it turns up. Safe to call at any time. */
    synchronized void search() {
        if (searching || closed) return;
        searching = true;
        background(new Runnable() {
            @Override public void run() {
                String found = null;
                while (!closed && found == null) {
                    found = look();
                    if (found == null) pause(2000);
                }
                searching = false;
                if (found != null) {
                    host = found;
                    listener.found(found);
                }
            }
        });
    }

    /** Somebody typed an address. Returns false if Jarvis is not there. */
    boolean use(String typed) {
        String at = typed.trim().replaceFirst("^https?://", "").replaceFirst("[:/].*$", "");
        if (at.isEmpty() || !isJarvis(at)) return false;
        host = at;
        listener.found(at);
        return true;
    }

    private String look() {
        String last = host;
        if (last != null && isJarvis(last)) return last;
        for (String at : ask()) if (isJarvis(at)) return at;
        return null;
    }

    /** Shouts on every network this phone is on, and collects who answers. */
    private static Set<String> ask() {
        Set<String> answers = new LinkedHashSet<>();
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setBroadcast(true);
            byte[] question = "JARVIS?".getBytes(StandardCharsets.US_ASCII);
            Set<InetAddress> everyone = new LinkedHashSet<>();
            everyone.add(InetAddress.getByName("255.255.255.255"));
            for (NetworkInterface net : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!net.isUp()) continue;
                for (InterfaceAddress a : net.getInterfaceAddresses()) {
                    if (a.getBroadcast() != null) everyone.add(a.getBroadcast());
                }
            }
            for (InetAddress to : everyone) {
                try {
                    socket.send(new DatagramPacket(question, question.length, to, JARVIS_PORT));
                } catch (IOException ignored) {
                    // No way out on that network; the others may do.
                }
            }
            long until = System.currentTimeMillis() + 1500;
            byte[] buffer = new byte[64];
            for (;;) {
                int left = (int) (until - System.currentTimeMillis());
                if (left <= 0) break;
                socket.setSoTimeout(left);
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                try {
                    socket.receive(packet);
                } catch (SocketTimeoutException e) {
                    break;
                }
                String said = new String(buffer, 0, packet.getLength(), StandardCharsets.US_ASCII);
                if (said.startsWith("JARVIS ")) answers.add(packet.getAddress().getHostAddress());
            }
        } catch (IOException ignored) {
            // No network yet. The search goes on.
        }
        return answers;
    }

    private static boolean isJarvis(String at) {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress(at, JARVIS_PORT), 2000);
            socket.setSoTimeout(2000);
            socket.getOutputStream().write(
                ("GET /hello HTTP/1.1\r\nHost: " + at + ":" + JARVIS_PORT + "\r\nConnection: close\r\n\r\n")
                    .getBytes(StandardCharsets.US_ASCII));
            ByteArrayOutputStream reply = new ByteArrayOutputStream();
            byte[] buffer = new byte[1024];
            InputStream in = socket.getInputStream();
            for (int n; reply.size() < 4096 && (n = in.read(buffer)) > 0; ) reply.write(buffer, 0, n);
            return reply.toString("UTF-8").contains("\"jarvis\":1");
        } catch (IOException | IllegalArgumentException e) {
            return false;
        }
    }

    private void carry(Socket phone) {
        final Socket pc = new Socket();
        try {
            String to = host;
            if (to == null) throw new IOException("not found yet");
            pc.connect(new InetSocketAddress(to, JARVIS_PORT), 3000);
            pc.setTcpNoDelay(true);
            phone.setTcpNoDelay(true);
        } catch (IOException e) {
            shut(phone);
            shut(pc);
            // The computer may be off, or may have a new address.
            search();
            return;
        }
        final Socket here = phone;
        background(new Runnable() {
            @Override public void run() { pump(pc, here); }
        });
        pump(phone, pc);
    }

    /** Copies until either side closes, then closes both. */
    private static void pump(Socket from, Socket to) {
        byte[] buffer = new byte[16 * 1024];
        try {
            InputStream in = from.getInputStream();
            OutputStream out = to.getOutputStream();
            for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
        } catch (IOException ignored) {
            // Closed by the other direction, or the Wi-Fi went.
        } finally {
            shut(from);
            shut(to);
        }
    }

    private static void shut(Socket s) {
        try { s.close(); } catch (IOException ignored) { }
    }

    private static void pause(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }

    private static void background(Runnable work) {
        Thread t = new Thread(work, "jarvis-tunnel");
        t.setDaemon(true);
        t.start();
    }
}
