import type {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodeProperties,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, UserError, sleep } from 'n8n-workflow';

const BASE_URL = 'https://sms-verification-number.com/stubs/handler_api';

// What the API markers mean, in words a user can act on. Texts mirror the
// reference implementation; the API key never appears in any of them.
const ERROR_TEXTS: Record<string, string> = {
	BAD_KEY: 'The API key is not accepted. Check the credential and try again.',
	ERROR_API:
		'Either the parameters are wrong (unknown service, country or activation ID) ' +
		'or the provider had a hiccup. Check the values against Service > Get Many and ' +
		'Country > Get Many before retrying.',
	ERROR_SQL: 'Server-side error on the provider side. Retry with a backoff.',
	BAD_ACTION: 'Malformed parameters, for example an activation ID that is not a number.',
	NO_METHOD: 'Unknown action.',
	BAD_STATUS:
		'The activation is not in a state where that call makes sense: it may be ' +
		'cancelled, already finished, or still waiting for its first code.',
	NO_BALANCE: 'The account balance is empty. It has to be topped up before ordering.',
	NO_NUMBERS:
		'No numbers for this country and service right now. Change country, or set operator to any.',
	NO_ACTIVATION: 'Unknown activation ID, or the 20 minutes already ran out.',
	CANNOT_BEFORE_2_MIN:
		'This cancel came too early for the API. Wait a couple of minutes and repeat.',
	REQUEST_LIMIT: 'Over the rate limit. Slow the polling down.',
	WRONG_MAX_PRICE: 'The max price is below the current minimum for this service.',
	BANNED: 'The account is blocked.',
};

// The reply is provider-controlled text landing in workflow data: cap it so a
// broken or hostile upstream cannot flood the output.
function explainReply(reply: string): string {
	const head = reply.split(':')[0];
	return ERROR_TEXTS[head] ?? `The API answered: ${reply.slice(0, 300)}`;
}

interface Country {
	id: number;
	name: string;
	operators: Record<string, string>;
}

interface Service {
	id: string;
	name: string;
	price: number;
	quantity: number;
	deliverability?: string;
}

interface ApiResult {
	reply?: string;
	error?: string;
}

// Helpers never throw: they return either the reply or the explained failure,
// and the caller (execute or a loadOptions method) throws a UserError. This
// keeps the API key out of every failure path: runtimes are free to quote the
// request URL (with the api_key in the query) in request failure messages.
async function apiCall(
	helpers: IExecuteFunctions['helpers'] | ILoadOptionsFunctions['helpers'],
	apiKey: string,
	params: Record<string, string | number>,
): Promise<ApiResult> {
	let response: unknown;
	try {
		response = await helpers.httpRequest({
			method: 'GET',
			url: BASE_URL,
			qs: { api_key: apiKey, lang: 'en', ...params },
			headers: { Accept: '*/*' },
		});
	} catch {
		return { error: 'Network error reaching the SV Number API.' };
	}
	return { reply: String(response).trim() };
}

async function apiJsonResult<T>(
	helpers: IExecuteFunctions['helpers'] | ILoadOptionsFunctions['helpers'],
	apiKey: string,
	params: Record<string, string | number>,
): Promise<{ data?: T; error?: string }> {
	const result = await apiCall(helpers, apiKey, params);
	if (result.error) return { error: result.error };
	try {
		return { data: JSON.parse(result.reply as string) as T };
	} catch {
		return { error: explainReply(result.reply as string) };
	}
}

async function apiExpectResult(
	helpers: IExecuteFunctions['helpers'],
	apiKey: string,
	marker: string,
	params: Record<string, string | number>,
): Promise<ApiResult> {
	const result = await apiCall(helpers, apiKey, params);
	if (result.error) return { error: result.error };
	if (!(result.reply as string).startsWith(marker)) {
		return { error: explainReply(result.reply as string) };
	}
	return result;
}

// A short query lands inside unrelated names: "x" sits in the middle of
// "Maxim". Matching the whole word first keeps those below the site the user
// actually asked for.
const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (name: string, needle: string) =>
	needle.length > 0 && new RegExp(`(^|[^a-z0-9])${escapeRe(needle)}([^a-z0-9]|$)`).test(name);

// The catalogue is written in site names, a user often holds a URL:
// "discord.com" has to find "Discord". Strip what the URL adds around the name
// and keep the raw query as well, because a few entries spell the domain out.
const bareName = (query: string) =>
	query
		.toLowerCase()
		.trim()
		.replace(/^[a-z]+:\/\//, '')
		.replace(/^www\./, '')
		.replace(/\/.*$/, '')
		.replace(/\.[a-z]{2,}$/, '');

// Lower is better.
const rankService = (service: Service, query: string, bare: string) => {
	const id = service.id.toLowerCase();
	const name = service.name.toLowerCase();
	if (id === query || id === bare) return 0;
	if (name === query || name === bare) return 1;
	if (wholeWord(name, query)) return 2;
	if (wholeWord(name, bare)) return 3;
	if (name.includes(query)) return 4;
	if (name.startsWith(bare)) return 5;
	if (name.includes(bare)) return 6;
	return -1;
};

export class SvNumber implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SV Number',
		name: 'svNumber',
		// eslint-disable-next-line n8n-nodes-base/node-class-description-icon-not-svg
		icon: 'file:svNumber.png',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Phone numbers for SMS verification from sms-verification-number.com',
		defaults: {
			name: 'SV Number',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'svNumberApi',
				required: true,
			},
		],
		codex: {
			categories: ['Communication'],
		},
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Account',
						value: 'account',
					},
					{
						name: 'Activation',
						value: 'activation',
					},
					{
						name: 'Country',
						value: 'country',
					},
					{
						name: 'Service',
						value: 'service',
					},
				],
				default: 'account',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['account'],
					},
				},
				options: [
					{
						name: 'Get Balance',
						value: 'getBalance',
						description: 'Retrieve the current account balance',
						action: 'Get account balance',
					},
				],
				default: 'getBalance',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['country'],
					},
				},
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'Retrieve a list of countries with their operators',
						action: 'Get many countries',
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['service'],
					},
				},
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						description:
							'Retrieve a list of services available in a country, with price and statistics',
						action: 'Get many services',
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['activation'],
					},
				},
				options: [
					{
						name: 'Cancel',
						value: 'cancel',
						description: 'Cancel an activation and get the money back to the balance',
						action: 'Cancel activation',
					},
					{
						name: 'Finish',
						value: 'finish',
						description: 'Close an activation after the code was used',
						action: 'Finish activation',
					},
					{
						name: 'Get Status',
						value: 'getStatus',
						description: 'Retrieve the current status of an activation',
						action: 'Get activation status',
					},
					{
						name: 'Order Number',
						value: 'orderNumber',
						description: 'Order a private number for one service in one country',
						action: 'Order number',
					},
					{
						name: 'Request Another SMS',
						value: 'requestAnotherSms',
						description: 'Ask for one more code on the same number',
						action: 'Request another SMS',
					},
					{
						name: 'Wait For Code',
						value: 'waitForCode',
						description: 'Poll the activation until the verification code arrives',
						action: 'Wait for code',
					},
				],
				default: 'orderNumber',
			},

			// Country > Get Many
			{
				displayName: 'Name Filter',
				name: 'nameFilter',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['country'],
						operation: ['getAll'],
					},
				},
				placeholder: 'e.g. united',
				description: "Filter by country name, case-insensitive. Empty returns every country.",
			},

			// Service > Get Many
			{
				displayName: 'Country Name or ID',
				name: 'country',
				type: 'options',
				required: true,
				default: '',
				typeOptions: {
					loadOptionsMethod: 'getCountries',
				},
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
					},
				},
				description: 'The country the numbers come from. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Search',
				name: 'search',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['service'],
						operation: ['getAll'],
					},
				},
				placeholder: 'e.g. discord.com',
				description:
					'Site name or domain, both work. Empty returns every service of the country.',
			},

			// Activation > Order Number
			{
				displayName: 'Service',
				name: 'service',
				type: 'resourceLocator',
				required: true,
				default: { mode: 'list', value: '' },
				displayOptions: {
					show: {
						resource: ['activation'],
						operation: ['orderNumber'],
					},
				},
				description:
					'The site you are registering with. A number bought for one service does not receive another service’s SMS.',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'searchServices',
							searchable: true,
						},
					},
					{
						displayName: 'By Code',
						name: 'id',
						type: 'string',
						placeholder: 'e.g. tg',
					},
				],
			},
			{
				displayName: 'Country Name or ID',
				name: 'country',
				type: 'options',
				required: true,
				default: '',
				typeOptions: {
					loadOptionsMethod: 'getCountries',
				},
				displayOptions: {
					show: {
						resource: ['activation'],
						operation: ['orderNumber'],
					},
				},
				description: 'The country the number comes from. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Operator Name or ID',
				name: 'operator',
				type: 'options',
				default: 'any',
				typeOptions: {
					loadOptionsMethod: 'getOperators',
					loadOptionsDependsOn: ['country'],
				},
				displayOptions: {
					show: {
						resource: ['activation'],
						operation: ['orderNumber'],
					},
				},
				description: 'The mobile operator. Keep "any" to keep the pool wide. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Max Price',
				name: 'maxPrice',
				type: 'number',
				default: 0,
				typeOptions: {
					minValue: 0,
				},
				displayOptions: {
					show: {
						resource: ['activation'],
						operation: ['orderNumber'],
					},
				},
				description:
					'Ceiling per activation in USD. 0 means no limit. Prices float with demand.',
			},

			// Activation > Get Status / Wait For Code / Finish / Cancel / Request Another SMS
			{
				displayName: 'Activation ID',
				name: 'activationId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['activation'],
						operation: ['getStatus', 'waitForCode', 'finish', 'cancel', 'requestAnotherSms'],
					},
				},
				description: 'The ID returned by the Order Number operation',
			},
			{
				displayName: 'Timeout',
				name: 'timeoutSeconds',
				type: 'number',
				default: 300,
				typeOptions: {
					minValue: 1,
					maxValue: 1200,
				},
				displayOptions: {
					show: {
						resource: ['activation'],
						operation: ['waitForCode'],
					},
				},
				description: 'How long to wait for the code in seconds, up to the 20 minute life of the activation',
			},
			{
				displayName: 'Poll Interval',
				name: 'pollIntervalSeconds',
				type: 'number',
				default: 4,
				typeOptions: {
					minValue: 2,
					maxValue: 60,
				},
				displayOptions: {
					show: {
						resource: ['activation'],
						operation: ['waitForCode'],
					},
				},
				description:
					'Seconds between status checks. Values under 2 seconds trigger the API rate limit.',
			},
		] as INodeProperties[],
	};

	methods = {
		loadOptions: {
			async getCountries(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const { apiKey } = await this.getCredentials('svNumberApi');
				const result = await apiJsonResult<Country[]>(this.helpers, String(apiKey), {
					action: 'getCountryAndOperators',
				});
				if (result.error) throw new UserError(result.error);
				return (result.data as Country[]).map((c) => ({ name: c.name, value: c.id }));
			},
			async getOperators(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const { apiKey } = await this.getCredentials('svNumberApi');
				const country = this.getCurrentNodeParameter('country') as number | '';
				const options: INodePropertyOptions[] = [{ name: 'Any', value: 'any' }];
				if (country === '' || country === undefined) return options;
				const countries = await apiJsonResult<Country[]>(this.helpers, String(apiKey), {
					action: 'getCountryAndOperators',
				});
				if (countries.error) throw new UserError(countries.error);
				const found = (countries.data as Country[]).find((c) => c.id === Number(country));
				if (!found) return options;
				for (const [id, label] of Object.entries(found.operators)) {
					options.push({ name: label || id, value: id });
				}
				return options;
			},
		},
		listSearch: {
			async searchServices(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const { apiKey } = await this.getCredentials('svNumberApi');
				const country = this.getCurrentNodeParameter('country') as number | '';
				if (country === '' || country === undefined) return { results: [] };
				const result = await apiJsonResult<Service[]>(this.helpers, String(apiKey), {
					action: 'getServicesAndCostWithStatistics',
					country: Number(country),
				});
				if (result.error) throw new UserError(result.error);
				const services = result.data as Service[];

				const query = filter?.toLowerCase().trim() ?? '';
				let ranked = services.map((s) => ({ s, r: query ? rankService(s, query, bareName(query) || query) : 0 }));
				if (query) ranked = ranked.filter((hit) => hit.r >= 0);
				ranked.sort((a, b) => a.r - b.r || b.s.quantity - a.s.quantity);

				return {
					results: ranked.map(({ s }) => ({
						name: `${s.name} (${s.id}) - $${s.price}, ${s.quantity} online`,
						value: s.id,
					})),
				};
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const { apiKey } = await this.getCredentials('svNumberApi');
		const key = String(apiKey);

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				if (resource === 'account' && operation === 'getBalance') {
					// getBalance answers with a bare number, not with a marker
					const result = await apiCall(this.helpers, key, { action: 'getBalance' });
					if (result.error) throw new UserError(result.error);
					const balance = Number(result.reply);
					if (Number.isNaN(balance)) throw new UserError(explainReply(result.reply as string));
					returnData.push({
						json: { balance, currency: 'USD' },
						pairedItem: { item: i },
					});
				} else if (resource === 'country' && operation === 'getAll') {
					const nameFilter = this.getNodeParameter('nameFilter', i, '') as string;
					const countries = await apiJsonResult<Country[]>(this.helpers, key, {
						action: 'getCountryAndOperators',
					});
					if (countries.error) throw new UserError(countries.error);
					const query = nameFilter.toLowerCase().trim();
					const found = query
						? (countries.data as Country[]).filter((c) => c.name.toLowerCase().includes(query))
						: (countries.data as Country[]);
					for (const c of found) {
						returnData.push({
							json: { id: c.id, name: c.name, operators: Object.keys(c.operators) },
							pairedItem: { item: i },
						});
					}
				} else if (resource === 'service' && operation === 'getAll') {
					const country = this.getNodeParameter('country', i) as number;
					const search = this.getNodeParameter('search', i, '') as string;
					const result = await apiJsonResult<Service[]>(this.helpers, key, {
						action: 'getServicesAndCostWithStatistics',
						country,
					});
					if (result.error) throw new UserError(result.error);
					const services = result.data as Service[];
					const view = (s: Service) => {
						// the API sends 0 where it has no statistics, which is not the
						// same as "nothing arrives"
						const measured = Number(s.deliverability ?? 0);
						return {
							service: s.id,
							name: s.name,
							price: s.price,
							online: s.quantity,
							deliveredPercent: measured > 0 ? measured : null,
						};
					};
					const query = search.toLowerCase().trim();
					let ranked = services.map((s) => ({
						s,
						r: query ? rankService(s, query, bareName(query) || query) : 0,
					}));
					if (query) ranked = ranked.filter((hit) => hit.r >= 0);
					ranked.sort((a, b) => a.r - b.r || b.s.quantity - a.s.quantity);
					for (const { s } of ranked) {
						returnData.push({ json: view(s), pairedItem: { item: i } });
					}
				} else if (resource === 'activation' && operation === 'orderNumber') {
					const service = this.getNodeParameter('service', i, '', { extractValue: true }) as string;
					const country = this.getNodeParameter('country', i) as number;
					const operator = this.getNodeParameter('operator', i, 'any') as string;
					const maxPrice = this.getNodeParameter('maxPrice', i, 0) as number;
					const params: Record<string, string | number> = {
						action: 'getNumber',
						service,
						country,
						operator,
					};
					if (maxPrice > 0) params.maxPrice = maxPrice;
					const result = await apiExpectResult(this.helpers, key, 'ACCESS_NUMBER', params);
					if (result.error) throw new UserError(result.error);
					const [, id, phone] = (result.reply as string).split(':');
					returnData.push({
						json: {
							activationId: id,
							phone,
							note: 'The phone has no leading +. Add it when the signup form wants E.164.',
						},
						pairedItem: { item: i },
					});
				} else if (resource === 'activation' && operation === 'getStatus') {
					const activationId = this.getNodeParameter('activationId', i) as string;
					const result = await apiCall(this.helpers, key, {
						action: 'getStatus',
						id: activationId,
					});
					if (result.error) throw new UserError(result.error);
					const reply = result.reply as string;
					if (reply.startsWith('STATUS_OK')) {
						returnData.push({
							json: { state: 'ok', code: reply.split(':')[1] },
							pairedItem: { item: i },
						});
					} else if (reply === 'STATUS_WAIT_CODE') {
						returnData.push({
							json: { state: 'waitingForCode', code: null },
							pairedItem: { item: i },
						});
					} else if (reply === 'STATUS_WAIT_RESEND') {
						returnData.push({
							json: { state: 'waitingForResend', code: null },
							pairedItem: { item: i },
						});
					} else if (reply === 'STATUS_CANCEL') {
						returnData.push({
							json: { state: 'cancelled', code: null },
							pairedItem: { item: i },
						});
					} else {
						throw new UserError(explainReply(reply));
					}
				} else if (resource === 'activation' && operation === 'waitForCode') {
					const activationId = this.getNodeParameter('activationId', i) as string;
					const timeoutSeconds = this.getNodeParameter('timeoutSeconds', i, 300) as number;
					const pollIntervalSeconds = this.getNodeParameter('pollIntervalSeconds', i, 4) as number;
					const deadline = Date.now() + Math.min(Math.max(timeoutSeconds, 1), 20 * 60) * 1000;
					let done = false;
					while (Date.now() < deadline && !done) {
						const result = await apiCall(this.helpers, key, {
							action: 'getStatus',
							id: activationId,
						});
						if (result.error) throw new UserError(result.error);
						const reply = result.reply as string;
						if (reply.startsWith('STATUS_OK')) {
							returnData.push({
								json: { activationId, code: reply.split(':')[1], state: 'ok' },
								pairedItem: { item: i },
							});
							done = true;
						} else if (reply === 'STATUS_CANCEL') {
							// the same answer covers a cancellation you made and the 20 minute expiry
							returnData.push({
								json: {
									activationId,
									code: null,
									state: 'cancelled',
									next:
										'The activation is over and the money is back on the balance. ' +
										'Order a fresh number instead of calling this ID again.',
								},
								pairedItem: { item: i },
							});
							done = true;
						} else if (!reply.startsWith('STATUS_')) {
							throw new UserError(explainReply(reply));
						} else {
							await sleep(Math.max(pollIntervalSeconds, 2) * 1000);
						}
					}
					if (!done) {
						returnData.push({
							json: {
								activationId,
								code: null,
								state: 'timeout',
								next: 'Cancel the activation to get the money back, or wait again.',
							},
							pairedItem: { item: i },
						});
					}
				} else if (resource === 'activation' && operation === 'finish') {
					const activationId = this.getNodeParameter('activationId', i) as string;
					const result = await apiExpectResult(this.helpers, key, 'ACCESS_ACTIVATION', {
						action: 'setStatus',
						id: activationId,
						status: 6,
					});
					if (result.error) throw new UserError(result.error);
					returnData.push({
						json: { activationId, state: 'finished' },
						pairedItem: { item: i },
					});
				} else if (resource === 'activation' && operation === 'cancel') {
					const activationId = this.getNodeParameter('activationId', i) as string;
					const result = await apiExpectResult(this.helpers, key, 'ACCESS_CANCEL', {
						action: 'setStatus',
						id: activationId,
						status: 8,
					});
					if (result.error) throw new UserError(result.error);
					returnData.push({
						json: { activationId, state: 'cancelled', money: 'returned to the balance' },
						pairedItem: { item: i },
					});
				} else if (resource === 'activation' && operation === 'requestAnotherSms') {
					const activationId = this.getNodeParameter('activationId', i) as string;
					const result = await apiExpectResult(this.helpers, key, 'ACCESS_RETRY_GET', {
						action: 'setStatus',
						id: activationId,
						status: 3,
					});
					if (result.error) throw new UserError(result.error);
					returnData.push({
						json: { activationId, state: 'waiting for another SMS' },
						pairedItem: { item: i },
					});
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: (error as Error).message,
					itemIndex: i,
				});
			}
		}

		return [returnData];
	}
}
