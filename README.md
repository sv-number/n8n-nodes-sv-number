# n8n-nodes-sv-number

[n8n](https://n8n.io) community node for [SV Number](https://sms-verification-number.com): rent phone numbers and receive SMS codes in your workflows.

## Features

- Order a private number for a chosen service and country, with optional operator and max price.
- Wait for the SMS code inside the workflow: the node polls until the code arrives or the timeout ends.
- Finish, cancel or request another SMS on the same number. A cancelled activation returns the money to the balance.
- Look up countries, operators and services with live prices and delivery statistics.
- Works as a tool for the n8n AI Agent node.

## Getting started

1. Create an account on [sms-verification-number.com](https://sms-verification-number.com) and copy the API key from your profile.
2. Install the node (see below) and add a **SV Number API** credential with that key.
3. Add the **SV Number** node, choose Account: Get Balance and run it to check the key.
4. Build the order, wait, finish flow from the example workflow below.

## Install

In n8n open **Settings → Community Nodes → Install**, enter `n8n-nodes-sv-number` and confirm. See the [n8n guide to installing community nodes](https://docs.n8n.io/integrations/community-nodes/installation-and-management/).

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
| Wait For Code | Poll the activation until the SMS code arrives. Default poll interval 4 seconds (minimum 2), timeout up to 20 minutes. |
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

## Resources

- [API for receiving SMS codes](https://sms-verification-number.com/en/api-sms-activate/)
- [SV Number for AI agents and automation](https://sms-verification-number.com/en/number-for-ai-agents/)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/community-nodes/installation-and-management/)
- [n8n community forum](https://community.n8n.io/)
- Issues and questions: [GitHub issues](https://github.com/sv-number/n8n-nodes-sv-number/issues)

## License

MIT
