# n8n-nodes-sv-number

[n8n](https://n8n.io) community node for [SV Number](https://sms-verification-number.com): rent phone numbers and receive SMS codes in your workflows.

## Install

In n8n open **Settings → Community Nodes → Install**, enter `n8n-nodes-sv-number` and confirm. See the [n8n guide to installing community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).

Self-hosted with npm:

```sh
cd ~/.n8n/nodes
npm install n8n-nodes-sv-number
```

Then restart n8n. The "SV Number" node appears in the nodes panel.

## Credentials

The node uses one credential: **SV Number API**.

| Field | Description |
|---|---|
| API Key | The API key of your SV Number account. Find it in your profile on sms-verification-number.com. |

The credential test calls `getBalance`. A wrong key answers with a "The API key is not accepted" message.

## Operations

### Account

| Operation | Description |
|---|---|
| Get Balance | Retrieve the current account balance (USD). |

### Country

| Operation | Description |
|---|---|
| Get Many | Retrieve a list of countries with their operators. Optional name filter. |

### Service

| Operation | Description |
|---|---|
| Get Many | Retrieve a list of services available in a country, with price, online count and delivery statistics. Optional search by site name or domain. The service code `ot` ("notInList") receives SMS from any sender that is not in the catalogue. |

### Activation

| Operation | Description |
|---|---|
| Order Number | Order a private number for one service in one country. Optional operator and max price. Returns the activation ID and the phone number. The number is held for 20 minutes. |
| Get Status | Retrieve the current status of an activation, and the code when it has arrived. |
| Wait For Code | Poll the activation until the verification code arrives. Default poll interval 4 seconds (minimum 2), timeout up to 20 minutes. |
| Request Another SMS | Ask for one more code on the same number. Works only after a first code has arrived. |
| Finish | Close an activation after the code was used. Do this on every success: a forgotten activation holds money until it expires. |
| Cancel | Cancel an activation when no code arrived. The money returns to the balance in full. If the API answers that it is too early, wait a couple of minutes and repeat. |

The service code has to be the one for the site you are registering with. A number bought for one service does not receive another service's SMS.

## Example workflow

Order a number, wait for the code, then finish the activation:

1. **SV Number** (Activation: Order Number). Choose the service and country. The output has `activationId` and `phone`.
2. Use `{{ $json.phone }}` in the signup form of the target site and trigger the SMS there (for example with a browser or HTTP request node).
3. **SV Number** (Activation: Wait For Code). Set Activation ID to `{{ $json.activationId }}` from the first node. The node polls and outputs `code` when it arrives.
4. **SV Number** (Activation: Finish). Set Activation ID to `{{ $json.activationId }}`. This closes the activation so it does not hold money.

If no code arrives, use Cancel instead of Finish to get the money back to the balance.

## API

The node talks to the plain-text marker API at `https://sms-verification-number.com/stubs/handler_api`. Details for agents and automation: https://sms-verification-number.com/en/number-for-ai-agents/

## License

MIT
