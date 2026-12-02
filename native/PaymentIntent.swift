import Foundation
import FoundationModels

@main
struct Interpreter {
    static func main() async {
        do { try await generate() }
        catch {
            if #available(macOS 27, *), let cause = error as? LanguageModelError {
                let reason: String = switch cause {
                case .contextSizeExceeded: "context size"
                case .rateLimited: "rate limit"
                case .guardrailViolation: "guardrail"
                case .refusal: "refusal"
                case .unsupportedCapability: "unsupported capability"
                case .unsupportedTranscriptContent: "unsupported transcript"
                case .unsupportedGenerationGuide: "unsupported guide"
                case .unsupportedLanguageOrLocale: "unsupported locale"
                case .timeout: "timeout"
                @unknown default: "unknown"
                }
                FileHandle.standardError.write(Data((reason + "\n").utf8))
            }
            FileHandle.standardError.write(Data("Model unavailable (\(String(reflecting: type(of: error))))\n".utf8))
            exit(1)
        }
    }
    static func generate() async throws {
        guard SystemLanguageModel.default.availability == .available else {
            throw CocoaError(.featureUnsupported)
        }
        let text = DynamicGenerationSchema(type: String.self)
        let intent = DynamicGenerationSchema(name: "Intent", anyOf: ["payment", "balance", "rent", "maturity", "unknown"])
        let structure = DynamicGenerationSchema(name: "Proposal", properties: [
            .init(name: "intent", description: "Classify the user's explicit request.", schema: intent),
            .init(name: "recipient", description: "For payment only, copy the recipient verbatim. Otherwise empty.", schema: text),
            .init(name: "amount", description: "For payment only, copy the exact numeric amount without currency. Otherwise empty.", schema: text)
        ])
        let schema = try GenerationSchema(root: structure, dependencies: [])
        let request = String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self)
        let session = LanguageModelSession(instructions: """
            Classify wallet requests. Payment means explicitly transferring funds.
            Balance asks how much can be spent. Rent asks about a protected bill.
            Maturity asks when funds unlock. Use unknown for other requests.
            Copy the recipient and amount only from the message.
            """)
        let result = try await session.respond(to: request, schema: schema, options: .init(sampling: .greedy))
        FileHandle.standardOutput.write(Data(result.content.jsonString.utf8))
    }
}
