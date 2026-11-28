import Foundation

struct RpcRequest: Decodable {
  let id: Int
  let method: String
  let params: [String: AnyCodable]?
}

struct RpcResponse: Encodable {
  let id: Int
  let result: AnyCodable?
  let error: RpcError?
}

struct RpcEvent: Encodable {
  let event: String
  let data: [String: AnyCodable]?
}

struct RpcError: Encodable {
  let code: String
  let message: String
}

struct AnyCodable: Codable {
  let value: Any

  init(_ value: Any) {
    self.value = value
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self.value = NSNull()
    } else if let b = try? container.decode(Bool.self) {
      self.value = b
    } else if let i = try? container.decode(Int.self) {
      self.value = i
    } else if let d = try? container.decode(Double.self) {
      self.value = d
    } else if let s = try? container.decode(String.self) {
      self.value = s
    } else if let arr = try? container.decode([AnyCodable].self) {
      self.value = arr.map { $0.value }
    } else if let dict = try? container.decode([String: AnyCodable].self) {
      self.value = dict.mapValues { $0.value }
    } else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON type")
    }
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch value {
    case is NSNull:
      try container.encodeNil()
    case let b as Bool:
      try container.encode(b)
    case let i as Int:
      try container.encode(i)
    case let i32 as Int32:
      try container.encode(Int(i32))
    case let d as Double:
      try container.encode(d)
    case let s as String:
      try container.encode(s)
    case let arr as [Any]:
      try container.encode(arr.map { AnyCodable($0) })
    case let dict as [String: Any]:
      try container.encode(dict.mapValues { AnyCodable($0) })
    default:
      try container.encode(String(describing: value))
    }
  }
}

extension Dictionary where Key == String, Value == AnyCodable {
  func str(_ key: String) -> String? {
    self[key]?.value as? String
  }
  func int(_ key: String) -> Int? {
    if let i = self[key]?.value as? Int { return i }
    if let d = self[key]?.value as? Double { return Int(d) }
    return nil
  }
  func dbl(_ key: String) -> Double? {
    if let d = self[key]?.value as? Double { return d }
    if let i = self[key]?.value as? Int { return Double(i) }
    return nil
  }
  func bool(_ key: String) -> Bool? {
    self[key]?.value as? Bool
  }
}

final class StdoutWriter: @unchecked Sendable {
  private let lock = NSLock()
  private let encoder = JSONEncoder()

  func sendResponse(_ resp: RpcResponse) {
    lock.lock()
    defer { lock.unlock() }
    if let data = try? encoder.encode(resp), let s = String(data: data, encoding: .utf8) {
      print(s)
      fflush(stdout)
    }
  }

  func sendEvent(_ name: String, data: [String: Any] = [:]) {
    lock.lock()
    defer { lock.unlock() }
    let payload = RpcEvent(event: name, data: data.mapValues { AnyCodable($0) })
    if let encoded = try? encoder.encode(payload), let s = String(data: encoded, encoding: .utf8) {
      print(s)
      fflush(stdout)
    }
  }
}
