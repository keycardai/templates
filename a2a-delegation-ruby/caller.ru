# frozen_string_literal: true

# Caller agent: verifies an inbound user bearer token bound to CALLER_BASE_URL,
# exchanges it via Keycard for a token scoped to TARGET_BASE_URL, and relays
# the target's A2A 1.0 message reply.

require_relative "lib/a2a_agent"

KEYCARD_URL = A2AAgent.require_env("KEYCARD_URL")
CLIENT_ID = A2AAgent.require_env("KEYCARD_CLIENT_ID")
CLIENT_SECRET = A2AAgent.require_env("KEYCARD_CLIENT_SECRET")
CALLER_PORT = ENV["CALLER_PORT"].to_s.empty? ? "9100" : ENV["CALLER_PORT"]
TARGET_PORT = ENV["TARGET_PORT"].to_s.empty? ? "9101" : ENV["TARGET_PORT"]
CALLER_BASE_URL = A2AAgent.base_url("CALLER_BASE_URL", CALLER_PORT)
TARGET_BASE_URL = A2AAgent.base_url("TARGET_BASE_URL", TARGET_PORT)

delegation = Keycardai::A2A::DelegationClient.new(
  issuer: KEYCARD_URL,
  client_id: CLIENT_ID,
  client_secret: CLIENT_SECRET
)

run A2AAgent.build_app(
  role: "caller",
  name: "delegation-caller",
  description: "Delegates the user's message to the target agent",
  keycard_url: KEYCARD_URL,
  base_url: CALLER_BASE_URL,
  skill: {
    "id" => "delegate",
    "name" => "delegate",
    "description" => "Exchange the user's token and invoke the target agent"
  }
) { |text:, auth:, owner:|
  _ = owner
  result = delegation.invoke(
    target: TARGET_BASE_URL,
    subject_token: auth.token,
    message: Keycardai::A2A.text_message(text)
  )
  reply = A2AAgent.extract_text(result.message&.dig("message", "parts"))
  raise Keycardai::A2A::InvocationError, "The target did not return an inline message" if reply.empty?

  reply
}
