# frozen_string_literal: true

# Target agent: verifies an inbound Keycard bearer token bound to
# TARGET_BASE_URL and returns its verified sub, act, and aud claims.

require_relative "lib/a2a_agent"

KEYCARD_URL = A2AAgent.require_env("KEYCARD_URL")
TARGET_PORT = ENV["TARGET_PORT"].to_s.empty? ? "9101" : ENV["TARGET_PORT"]
TARGET_BASE_URL = A2AAgent.base_url("TARGET_BASE_URL", TARGET_PORT)

run A2AAgent.build_app(
  role: "target",
  name: "delegation-target",
  description: "Reports the verified token claims",
  keycard_url: KEYCARD_URL,
  base_url: TARGET_BASE_URL,
  skill: {
    "id" => "report-identity",
    "name" => "report-identity",
    "description" => "Return the verified subject, actor chain, and audience"
  }
) { |text:, auth:|
  _ = text
  JSON.dump(
    "sub" => auth.subject,
    "act" => auth.claims["act"],
    "aud" => auth.audiences
  )
}
