# frozen_string_literal: true

require "json"
require "securerandom"
require "keycardai/a2a"
require "keycardai/mcp"
require "keycardai/oauth"

module A2AAgent
  InvalidTaskOwnerError = Class.new(StandardError)

  # Thread-safe in-memory task store keyed by the issuer-scoped owner and task ID.
  class TaskStore
    def initialize
      @tasks = {}
      @mutex = Mutex.new
    end

    def put(id:, owner:, task:)
      @mutex.synchronize { @tasks[[owner, id]] = task }
    end

    def get(id:, owner:)
      @mutex.synchronize { @tasks[[owner, id]] }
    end
  end

  module_function

  def require_env(name)
    value = ENV[name].to_s
    abort("#{name} environment variable is required") if value.empty?
    value
  end

  def base_url(name, default_port)
    raw = ENV[name].to_s
    (raw.empty? ? "http://localhost:#{default_port}" : raw).chomp("/")
  end

  def subject_owner(auth)
    issuer = auth&.issuer
    subject = auth&.subject
    kind, id = subject.nil? || subject == "" ? ["client_id", auth&.client_id] : ["sub", subject]
    unless issuer.is_a?(String) && !issuer.empty? && id.is_a?(String) && !id.empty?
      raise InvalidTaskOwnerError, "Expected a verified Keycard token issuer and subject or client ID"
    end

    JSON.generate([kind, issuer, id])
  end

  def extract_text(parts)
    Array(parts).filter_map { |part| part["text"] if part.is_a?(Hash) && part["text"].is_a?(String) }.join
  end

  def json_response(status, payload, headers = {})
    [status, { "content-type" => "application/json" }.merge(headers), [JSON.dump(payload)]]
  end

  def rpc_error(id, code, message)
    json_response(200, { "jsonrpc" => "2.0", "id" => id, "error" => { "code" => code, "message" => message } })
  end

  def build_card(name:, description:, base_url:, skill:)
    {
      "name" => name,
      "description" => description,
      "version" => "0.1.0",
      "supportedInterfaces" => [
        {
          "url" => "#{base_url}#{Keycardai::A2A::JSONRPC_PATH}",
          "protocolBinding" => "JSONRPC",
          "protocolVersion" => Keycardai::A2A::PROTOCOL_VERSION
        }
      ],
      "capabilities" => { "streaming" => false },
      "defaultInputModes" => ["text/plain"],
      "defaultOutputModes" => ["text/plain"],
      "securitySchemes" => {
        "keycard" => {
          "httpAuthSecurityScheme" => { "scheme" => "bearer", "bearerFormat" => "JWT" }
        }
      },
      "securityRequirements" => [
        { "schemes" => { "keycard" => { "list" => [] } } }
      ],
      "skills" => [skill]
    }.freeze
  end

  def build_app(role:, name:, description:, keycard_url:, base_url:, skill:, &on_message)
    card = build_card(name: name, description: description, base_url: base_url, skill: skill)
    verifier = Keycardai::OAuth::TokenVerifier.new(issuers: keycard_url, resource_identifier: base_url)
    metadata = Keycardai::MCP::MetadataApp.new(
      issuer: keycard_url,
      resource_identifier: base_url,
      resource_name: name
    )
    task_store = TaskStore.new

    jsonrpc = lambda do |env|
      handle_jsonrpc(env, task_store, &on_message)
    end
    protected_jsonrpc = Keycardai::MCP::RequireBearerAuth.new(jsonrpc, verifier: verifier)

    lambda do |env|
      case env["PATH_INFO"]
      when "/healthz"
        json_response(200, { "status" => "ok", "role" => role })
      when Keycardai::A2A::AGENT_CARD_PATH
        json_response(200, card)
      when %r{\A/\.well-known/}
        metadata.call(env)
      when Keycardai::A2A::JSONRPC_PATH
        protected_jsonrpc.call(env)
      else
        json_response(404, { "error" => "not_found" })
      end
    end
  end

  def handle_jsonrpc(env, task_store, &on_message)
    request = JSON.parse(env["rack.input"].read)
    return rpc_error(nil, -32_600, "Invalid Request") unless request.is_a?(Hash)

    id = request["id"]
    auth = Keycardai::MCP.auth_info(env)
    owner = subject_owner(auth)

    case request["method"]
    when Keycardai::A2A::MESSAGE_SEND_METHOD
      incoming = request.dig("params", "message")
      parts = incoming.is_a?(Hash) ? incoming["parts"] : nil
      return rpc_error(id, -32_602, "Invalid params: message.parts is required") unless parts.is_a?(Array)

      incoming_task_id = incoming["taskId"].to_s
      unless incoming_task_id.empty?
        existing = task_store.get(id: incoming_task_id, owner: owner)
        return rpc_error(id, -32_001, "Task not found") unless existing

        return rpc_error(id, -32_004, "Task is already completed")
      end

      task_id = SecureRandom.uuid
      context_id = incoming["contextId"].to_s
      context_id = SecureRandom.uuid if context_id.empty?

      reply_text = on_message.call(text: extract_text(parts), auth: auth)
      message = {
        "messageId" => SecureRandom.uuid,
        "role" => Keycardai::A2A::ROLE_AGENT,
        "parts" => [{ "text" => reply_text }],
        "taskId" => task_id,
        "contextId" => context_id
      }
      task_store.put(
        id: task_id,
        owner: owner,
        task: {
          "id" => task_id,
          "contextId" => context_id,
          "status" => { "state" => "TASK_STATE_COMPLETED", "message" => message }
        }
      )
      json_response(200, { "jsonrpc" => "2.0", "id" => id, "result" => { "message" => message } })
    when "GetTask"
      task_id = request.dig("params", "id").to_s
      task = task_store.get(id: task_id, owner: owner)
      return rpc_error(id, -32_001, "Task not found") unless task

      json_response(200, { "jsonrpc" => "2.0", "id" => id, "result" => task })
    else
      rpc_error(id, -32_601, "Method not found")
    end
  rescue JSON::ParserError
    rpc_error(nil, -32_700, "Parse error")
  rescue InvalidTaskOwnerError => e
    json_response(401, { "error" => "invalid_token", "error_description" => e.message },
                  { "www-authenticate" => 'Bearer error="invalid_token"' })
  rescue Keycardai::Error => e
    rpc_error(id, -32_603, e.message)
  end
end
