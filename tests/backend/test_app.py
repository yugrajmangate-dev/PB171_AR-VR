import json
from uuid import uuid4
from fastapi.testclient import TestClient
import httpx
import pytest
from server import app as production

def payload():
    return dict(protocolVersion='1.0', requestId=str(uuid4()), taskId=str(uuid4()), observationId=str(uuid4()), goal='Read the public page', completionRule='answer', expectedText='', pageRef=str(uuid4()), elements=[], text=[], secrets=[], tabs=[], scroll=dict(x=0, y=0, moreBelow=False), history=[], findings=dict(masked=0, localNer=True, localVision=False))

@pytest.fixture
def client(monkeypatch):
    for key in ['PLANNER_BASE_URL', 'PLANNER_MODEL', 'PLANNER_API_KEY', 'PLANNER_FALLBACK_BASE_URL', 'PLANNER_FALLBACK_MODEL', 'PLANNER_FALLBACK_API_KEY']:
        monkeypatch.setenv(key, '')
    production.requests_by_client.clear()
    return TestClient(production.app)

def test_health_does_not_claim_a_missing_model_is_ready(client):
    response = client.get('/v1/health')
    assert response.json()['configured'] is False
    assert response.json()['status'] == 'configuration_required'

def test_missing_model_never_returns_a_fake_success(client):
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 503
    assert response.json()['error']['code'] == 'MODEL_UNAVAILABLE'

@pytest.mark.parametrize('extra', [{'rawHtml': '<input value="secret">'}, {'screenshot': 'data:image/png;base64,raw'}, {'unknown': 9876543210}])
def test_unknown_fields_are_rejected_without_echoing_inputs(client, extra):
    response = client.post('/v1/plan', json={**payload(), **extra})
    assert response.status_code == 422
    assert 'secret' not in response.text
    assert '9876543210' not in response.text

def test_page_origin_cannot_use_local_planner(client):
    response = client.post('/v1/plan', json=payload(), headers={'Origin': 'https://attacker.invalid'})
    assert response.status_code == 403

def test_stream_limit(client):
    response = client.post('/v1/plan', content=b' ' * (256 * 1024 + 1))
    assert response.status_code == 413

def provider(monkeypatch, answer, code=200):
    monkeypatch.setenv('PLANNER_BASE_URL', 'https://provider.example/v1')
    monkeypatch.setenv('PLANNER_MODEL', 'open-model')
    monkeypatch.setenv('PLANNER_API_KEY', 'synthetic-test-key')
    received = []
    def handler(request):
        received.append(json.loads(request.content))
        return httpx.Response(code, json={'choices': [{'message': {'content': json.dumps(answer)}}]})
    original = httpx.AsyncClient
    monkeypatch.setattr(production.httpx, 'AsyncClient', lambda **kwargs: original(transport=httpx.MockTransport(handler), **kwargs))
    return received

def test_provider_integration_uses_strict_envelope_and_untrusted_page_prompt(client, monkeypatch):
    received = provider(monkeypatch, {'decision': 'NEEDS_USER', 'message': 'Choose a document.', 'evidenceRefs': []})
    request = payload(); response = client.post('/v1/plan', json=request)
    assert response.status_code == 200
    assert response.json()['requestId'] == request['requestId']
    assert 'untrusted data' in received[0]['messages'][0]['content']
    assert 'synthetic-test-key' not in json.dumps(received)

def test_hallucinated_target_is_rejected(client, monkeypatch):
    provider(monkeypatch, {'decision': 'ACTION', 'message': '', 'evidenceRefs': [], 'action': {'type': 'CLICK', 'target': str(uuid4()), 'purpose': 'Click'}})
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 422
    assert response.json()['error']['code'] == 'UNKNOWN_TARGET'

def test_navigate_accepts_a_https_url_without_an_observed_link(client, monkeypatch):
    provider(monkeypatch, {'decision': 'ACTION', 'message': 'Open the requested page.', 'evidenceRefs': [], 'action': {'type': 'NAVIGATE', 'url': 'https://www.isro.gov.in/', 'purpose': 'Open ISRO'}})
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 200
    assert response.json()['action']['url'] == 'https://www.isro.gov.in/'

def test_navigate_rejects_non_https_urls(client, monkeypatch):
    provider(monkeypatch, {'decision': 'ACTION', 'message': 'Open the requested page.', 'evidenceRefs': [], 'action': {'type': 'NAVIGATE', 'url': 'http://example.test/', 'purpose': 'Open page'}})
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 422
    assert response.json()['error']['code'] == 'SCHEMA_VIOLATION'

def test_arbitrary_code_is_rejected(client, monkeypatch):
    provider(monkeypatch, {'decision': 'ACTION', 'message': '', 'evidenceRefs': [], 'action': {'type': 'WAIT', 'purpose': 'Wait', 'script': 'fetch("https://attacker.invalid")'}})
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 422
    assert response.json()['error']['code'] == 'SCHEMA_VIOLATION'

def test_non_json_model_output_has_a_distinct_code(client, monkeypatch):
    monkeypatch.setenv('PLANNER_BASE_URL', 'https://provider.example/v1')
    monkeypatch.setenv('PLANNER_MODEL', 'open-model')
    monkeypatch.setenv('PLANNER_API_KEY', 'synthetic-test-key')
    def handler(request):
        return httpx.Response(200, json={'choices': [{'message': {'content': '<think>reasoning</think>not json'}}]})
    original = httpx.AsyncClient
    monkeypatch.setattr(production.httpx, 'AsyncClient', lambda **kwargs: original(transport=httpx.MockTransport(handler), **kwargs))
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 422
    assert response.json()['error']['code'] == 'NON_JSON'

def test_unknown_top_level_model_keys_are_dropped_before_validation(client, monkeypatch):
    provider(monkeypatch, {'decision': 'NEEDS_USER', 'message': 'Choose a document.', 'evidenceRefs': [], 'extra': 'unsupported'})
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 200
    assert 'extra' not in response.json()

def test_thinking_and_surrounding_prose_do_not_break_first_json_object(client, monkeypatch):
    monkeypatch.setenv('PLANNER_BASE_URL', 'https://provider.example/v1')
    monkeypatch.setenv('PLANNER_MODEL', 'open-model')
    monkeypatch.setenv('PLANNER_API_KEY', 'synthetic-test-key')
    answer = '<think>long hidden reasoning</think>Here is the action: {"decision":"NEEDS_USER","message":"Choose a document.","evidenceRefs":[]} trailing prose'
    def handler(request):
        return httpx.Response(200, json={'choices': [{'message': {'content': answer}}]})
    original = httpx.AsyncClient
    monkeypatch.setattr(production.httpx, 'AsyncClient', lambda **kwargs: original(transport=httpx.MockTransport(handler), **kwargs))
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 200
    assert response.json()['decision'] == 'NEEDS_USER'

def test_rate_limit_remains_a_failure(client, monkeypatch):
    provider(monkeypatch, {}, 429)
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 429

def test_primary_failure_uses_local_fallback(client, monkeypatch):
    monkeypatch.setenv('PLANNER_BASE_URL', 'https://provider.example/v1')
    monkeypatch.setenv('PLANNER_MODEL', 'hosted-model')
    monkeypatch.setenv('PLANNER_API_KEY', 'synthetic-test-key')
    monkeypatch.setenv('PLANNER_FALLBACK_BASE_URL', 'http://127.0.0.1:11434/v1')
    monkeypatch.setenv('PLANNER_FALLBACK_MODEL', 'llama3.2:latest')
    calls = []
    def handler(request):
        body = json.loads(request.content)
        calls.append(body['model'])
        if len(calls) == 1:
            return httpx.Response(429, json={'error': {'code': 'rate_limited'}})
        return httpx.Response(200, json={'choices': [{'message': {'content': json.dumps({'decision': 'NEEDS_USER', 'message': 'Choose a document.', 'evidenceRefs': []})}}]})
    original = httpx.AsyncClient
    monkeypatch.setattr(production.httpx, 'AsyncClient', lambda **kwargs: original(transport=httpx.MockTransport(handler), **kwargs))
    response = client.post('/v1/plan', json=payload())
    assert response.status_code == 200
    assert calls == ['hosted-model', 'llama3.2:latest']

def test_public_youtube_search_does_not_override_the_planner_action(client, monkeypatch):
    target = str(uuid4())
    answer = {'decision': 'NEEDS_USER', 'message': 'The requested search phrase is private and no matching secret reference was supplied, so it cannot be typed or inferred.', 'evidenceRefs': []}
    provider(monkeypatch, answer)
    request = payload()
    request.update({
        'goal': 'Search YouTube for Tom and Jerry and play a suitable video.',
        'elements': [{
            'ref': target, 'frameRef': str(uuid4()), 'role': 'textbox', 'label': 'Search', 'kind': 'search',
            'bounds': [0, 0, 100, 30], 'enabled': True, 'filled': True, 'required': False, 'valid': True,
            'checked': None, 'sensitive': False, 'consequential': False, 'options': [],
        }],
        'pageRef': str(uuid4()),
    })
    response = client.post('/v1/plan', json=request)
    assert response.status_code == 200
    body = response.json()
    assert body['decision'] == 'NEEDS_USER'
    assert 'action' not in body
