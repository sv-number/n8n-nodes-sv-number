import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

export class SvNumberApi implements ICredentialType {
	name = 'svNumberApi';

	displayName = 'SV Number API';

	icon: Icon = { light: 'file:svNumberApi.svg', dark: 'file:svNumberApi.dark.svg' };

	documentationUrl = 'https://sms-verification-number.com/en/number-for-ai-agents/';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			required: true,
			description:
				'The API key of your SV Number account. Find it in your profile on sms-verification-number.com.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			qs: {
				api_key: '={{$credentials.apiKey}}',
			},
		},
	};

	// getBalance answers with a bare number on success and with BAD_KEY on a wrong key
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://sms-verification-number.com',
			url: '/stubs/handler_api',
			method: 'GET',
			qs: {
				action: 'getBalance',
				lang: 'en',
			},
		},
	};
}
