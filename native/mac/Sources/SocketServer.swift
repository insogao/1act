import Darwin
import Foundation

/// Rock-solid POSIX Unix Domain Socket NDJSON RPC server (`AF_UNIX`, `SOCK_STREAM`, chmod 0600).
/// Dispatches requests through the shared 1Act RPC router and broadcasts async events
/// (`user_cancelled`, `pip_focus`) to all connected clients.
final class UnixSocketServer: @unchecked Sendable {
  final class ClientConnection: @unchecked Sendable {
    let fd: Int32
    private let writeLock = NSLock()
    private var closed = false

    init(fd: Int32) {
      self.fd = fd
    }

    @discardableResult
    func writeLine(_ data: Data) -> Bool {
      writeLock.lock()
      defer { writeLock.unlock() }
      if closed { return false }

      return data.withUnsafeBytes { rawBuf -> Bool in
        guard let base = rawBuf.baseAddress else { return true }
        var total = 0
        let count = rawBuf.count
        while total < count {
          let n = Darwin.write(fd, base.advanced(by: total), count - total)
          if n > 0 {
            total += n
          } else if n < 0 && errno == EINTR {
            continue
          } else {
            return false
          }
        }
        return true
      }
    }

    func close() {
      writeLock.lock()
      let shouldClose = !closed
      closed = true
      writeLock.unlock()
      if shouldClose {
        Darwin.shutdown(fd, SHUT_RDWR)
        Darwin.close(fd)
      }
    }
  }

  let socketPath: String
  private let onMessage: @Sendable (Data, @escaping @Sendable (RpcResponse) -> Void) -> Void
  private let acceptQueue = DispatchQueue(label: "com.1act.socket.accept", qos: .userInitiated)
  private let lock = NSLock()
  private let encoder = JSONEncoder()
  private var serverFd: Int32 = -1
  private var clients: [Int32: ClientConnection] = [:]
  private var isStopped = false
  private var ownsSocketFile = false

  init(
    socketPath: String,
    onMessage: @escaping @Sendable (Data, @escaping @Sendable (RpcResponse) -> Void) -> Void
  ) {
    self.socketPath = socketPath
    self.onMessage = onMessage
  }

  /// Probes whether an existing live 1Act server is already listening on `socketPath`.
  /// If `sendShowSetup` is true and a live server responds, sends a `show_setup` RPC to it.
  static func probeExistingServer(
    socketPath: String,
    sendShowSetup: Bool = false,
    bridgeUrl: String? = nil,
    extensionDir: String? = nil
  ) -> Bool {
    guard FileManager.default.fileExists(atPath: socketPath) else { return false }
    let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return false }
    defer { Darwin.close(fd) }

    var noSigPipe: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

    var tv = timeval(tv_sec: 1, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

    guard var addr = makeSockAddr(path: socketPath) else { return false }
    let connectRes = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
        Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    guard connectRes == 0 else { return false }

    if sendShowSetup {
      var params: [String: Any] = [:]
      if let b = bridgeUrl { params["bridgeUrl"] = b }
      if let e = extensionDir { params["extensionDir"] = e }
      let req: [String: Any] = ["id": 1, "method": "show_setup", "params": params]
      if let jsonData = try? JSONSerialization.data(withJSONObject: req),
         var payload = String(data: jsonData, encoding: .utf8) {
        payload.append("\n")
        if let bytes = payload.data(using: .utf8) {
          _ = bytes.withUnsafeBytes { raw in
            raw.baseAddress.map { Darwin.write(fd, $0, raw.count) }
          }
          var respBuf = [UInt8](repeating: 0, count: 512)
          _ = Darwin.read(fd, &respBuf, respBuf.count)
        }
      }
    }
    return true
  }

  private static func makeSockAddr(path: String) -> sockaddr_un? {
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(path.utf8)
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count < maxLen else { return nil }
    withUnsafeMutableBytes(of: &addr.sun_path) { raw in
      raw.initializeMemory(as: UInt8.self, repeating: 0)
      for (idx, byte) in pathBytes.enumerated() {
        raw[idx] = byte
      }
    }
    return addr
  }

  func start() throws {
    signal(SIGPIPE, SIG_IGN)

    let parentDir = (socketPath as NSString).deletingLastPathComponent
    if !parentDir.isEmpty {
      try FileManager.default.createDirectory(atPath: parentDir, withIntermediateDirectories: true)
    }

    guard var addr = Self.makeSockAddr(path: socketPath) else {
      throw NSError(
        domain: "OneActSocket",
        code: 400,
        userInfo: [NSLocalizedDescriptionKey: "Unix socket path exceeds 103 bytes: \(socketPath)"]
      )
    }

    // Remove stale socket file if present
    Darwin.unlink(socketPath)

    let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else {
      throw NSError(
        domain: "OneActSocket",
        code: Int(errno),
        userInfo: [NSLocalizedDescriptionKey: "socket() failed: \(String(cString: strerror(errno)))"]
      )
    }

    let bindRes = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
        Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    if bindRes != 0 {
      let err = errno
      Darwin.close(fd)
      throw NSError(
        domain: "OneActSocket",
        code: Int(err),
        userInfo: [NSLocalizedDescriptionKey: "bind(\(socketPath)) failed: \(String(cString: strerror(err)))"]
      )
    }

    // Restrict permissions strictly to owner (0600)
    _ = Darwin.chmod(socketPath, mode_t(0o600))

    if Darwin.listen(fd, 16) != 0 {
      let err = errno
      Darwin.close(fd)
      Darwin.unlink(socketPath)
      throw NSError(
        domain: "OneActSocket",
        code: Int(err),
        userInfo: [NSLocalizedDescriptionKey: "listen() failed: \(String(cString: strerror(err)))"]
      )
    }

    lock.lock()
    self.serverFd = fd
    self.isStopped = false
    self.ownsSocketFile = true
    lock.unlock()

    acceptQueue.async { [weak self] in
      self?.acceptLoop(listenFd: fd)
    }
  }

  private func acceptLoop(listenFd: Int32) {
    while true {
      lock.lock()
      let stopped = isStopped
      lock.unlock()
      if stopped { break }

      let clientFd = Darwin.accept(listenFd, nil, nil)
      if clientFd < 0 {
        let err = errno
        if err == EINTR { continue }
        lock.lock()
        let nowStopped = isStopped
        lock.unlock()
        if nowStopped || err == EBADF || err == EINVAL { break }
        usleep(10_000)
        continue
      }

      var noSigPipe: Int32 = 1
      setsockopt(clientFd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

      let conn = ClientConnection(fd: clientFd)
      lock.lock()
      if isStopped {
        lock.unlock()
        conn.close()
        break
      }
      clients[clientFd] = conn
      lock.unlock()

      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        self?.readClientLoop(conn)
      }
    }
  }

  private func readClientLoop(_ conn: ClientConnection) {
    var buffer = Data()
    var chunk = [UInt8](repeating: 0, count: 8192)
    let newline: UInt8 = 0x0A

    while true {
      let n = Darwin.read(conn.fd, &chunk, chunk.count)
      if n > 0 {
        buffer.append(contentsOf: chunk[0..<n])
        while let nlIdx = buffer.firstIndex(of: newline) {
          let rawLine = buffer.subdata(in: buffer.startIndex..<nlIdx)
          buffer.removeSubrange(buffer.startIndex...nlIdx)
          guard let lineStr = String(data: rawLine, encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !lineStr.isEmpty,
            let cleanData = lineStr.data(using: .utf8)
          else { continue }

          let respond: @Sendable (RpcResponse) -> Void = { [weak self, weak conn] resp in
            guard let self = self, let conn = conn else { return }
            self.sendResponse(resp, to: conn)
          }
          onMessage(cleanData, respond)
        }
      } else if n < 0 && errno == EINTR {
        continue
      } else {
        break
      }
    }

    removeClient(conn)
  }

  private func sendResponse(_ resp: RpcResponse, to conn: ClientConnection) {
    lock.lock()
    let encoded = try? encoder.encode(resp)
    lock.unlock()
    guard var data = encoded else { return }
    data.append(0x0A)
    if !conn.writeLine(data) {
      removeClient(conn)
    }
  }

  func broadcastEvent(_ name: String, data: [String: Any] = [:]) {
    let payload = RpcEvent(event: name, data: data.mapValues { AnyCodable($0) })
    lock.lock()
    let encoded = try? encoder.encode(payload)
    let activeClients = Array(clients.values)
    lock.unlock()

    guard var line = encoded else { return }
    line.append(0x0A)
    for conn in activeClients {
      if !conn.writeLine(line) {
        removeClient(conn)
      }
    }
  }

  private func removeClient(_ conn: ClientConnection) {
    lock.lock()
    clients.removeValue(forKey: conn.fd)
    lock.unlock()
    conn.close()
  }

  func stop() {
    lock.lock()
    if isStopped {
      lock.unlock()
      return
    }
    isStopped = true
    let sfd = serverFd
    serverFd = -1
    let activeClients = Array(clients.values)
    clients.removeAll()
    let shouldUnlink = ownsSocketFile
    ownsSocketFile = false
    lock.unlock()

    if sfd >= 0 {
      Darwin.shutdown(sfd, SHUT_RDWR)
      Darwin.close(sfd)
    }
    for conn in activeClients {
      conn.close()
    }
    if shouldUnlink {
      Darwin.unlink(socketPath)
    }
  }
}
