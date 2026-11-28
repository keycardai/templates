# frozen_string_literal: true

require_relative "../lib/a2a_agent"

def owner(**claims)
  token = Keycardai::OAuth::AccessToken.new(token: "", claims: claims.transform_keys(&:to_s))
  A2AAgent.subject_owner(token)
end

issuer = "https://zone.example/"
client = { iss: issuer, client_id: "shared-client" }
user_a = owner(**client, sub: "user-a")
user_b = owner(**client, sub: "user-b")
other_issuer = owner(**client, iss: issuer.chomp("/"), sub: "user-a")
fallback = owner(**client)

raise "Owner must preserve the issuer and subject" unless user_a == '["sub","https://zone.example/","user-a"]'
raise "Actor must not affect the owner" unless owner(**client, sub: "user-a", act: { "sub" => "caller" }) == user_a
raise "Missing subject must fall back to the client ID" unless fallback == '["client_id","https://zone.example/","shared-client"]'
raise "Empty subject must fall back to the client ID" unless owner(**client, sub: "") == fallback
raise "Subject must take precedence over the client ID" if owner(**client, sub: "shared-client") == fallback

store = A2AAgent::TaskStore.new
task = { "history" => ["private message"] }
store.put(id: "test-task", owner: user_a, task: task)
raise "Owner could not read the task" unless store.get(id: "test-task", owner: user_a) == task
[user_b, other_issuer].each do |other_owner|
  raise "Task leaked to a different owner" if store.get(id: "test-task", owner: other_owner)
end
puts "Issuer-scoped task owner checks passed"
