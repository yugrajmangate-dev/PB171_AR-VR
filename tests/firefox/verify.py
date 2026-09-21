"""Installed Firefox extension checks via Selenium, separate from Chromium."""
import json
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import subprocess
import threading
import time
from uuid import uuid4
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

ROOT = Path(__file__).resolve().parents[2]
wire = []
def decision(p):
    base = dict(protocolVersion='1.0', requestId=p['requestId'], taskId=p['taskId'], observationId=p['observationId'], message='Firefox fixture planner', evidenceRefs=[])
    def action(kind, **kwargs):
        return {**base, 'decision': 'ACTION', 'action': dict(id=str(uuid4()), observationId=p['observationId'], type=kind, purpose='Complete synthetic fixture', **kwargs)}
    for e in p['elements']:
        if e.get('secretKind') and not e['filled']:
            secret = next((s for s in p['secrets'] if s['kind'] == e['secretKind']), None)
            if secret: return action('FILL_SECRET', target=e['ref'], secretRef=secret['ref'])
        if e['kind'] == 'select' and not e['filled']:
            option = next((o for o in e['options'] if o['label'] == 'Computer Science'), None)
            if option: return action('SELECT', target=e['ref'], value=option['ref'])
        if e['kind'] == 'checkbox' and not e['checked']: return action('CLICK', target=e['ref'])
    for e in p['elements']:
        if 'Continue to review' in e['label']: return action('CLICK', target=e['ref'])
        if 'Submit application' in e['label']: return action('SUBMIT', target=e['ref'])
    if p['scroll']['moreBelow']: return action('SCROLL', direction='down', amount=500)
    return {**base, 'decision': 'DONE_PROPOSED', 'evidenceRefs': [t['ref'] for t in p['text']]}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        wire.append(body)
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers()
        self.wfile.write(json.dumps(decision(body)).encode())

def run():
    artifact = ROOT / 'artifacts'; artifact.mkdir(exist_ok=True)
    bundle = ROOT / 'dist' / 'firefox-mv2'
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    demo = subprocess.Popen(['node', 'scripts/demo-server.mjs'], cwd=ROOT, env={**os.environ, 'DEMO_PORT': '8766'}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
    options = Options(); options.add_argument('-headless')
    binary = os.getenv('FIREFOX_BINARY')
    if not binary:
        candidates = sorted((Path(os.environ.get('LOCALAPPDATA', '')) / 'ms-playwright').glob('firefox-*/firefox/firefox.exe'))
        binary = str(candidates[-1]) if candidates else None
    if binary: options.binary_location = binary
    extension_uuid = str(uuid4())
    options.set_preference('extensions.webextensions.uuids', json.dumps({'saarthi@sih171.local': extension_uuid}))
    driver = None
    try:
        driver = webdriver.Firefox(options=options, service=Service(service_args=['--allow-system-access']))
        driver.set_window_size(1250, 1100); driver.set_script_timeout(180)
        # Install the built directory through the local path transport, just
        # like about:debugging. Avoid base64 transport for the large assets.
        driver.execute('INSTALL_ADDON', {'path': str(bundle), 'temporary': True})
        driver.get('http://127.0.0.1:8766/scholarship'); site = driver.current_window_handle
        driver.switch_to.new_window('tab'); driver.get(f'moz-extension://{extension_uuid}/popup.html'); ui = driver.current_window_handle
        WebDriverWait(driver, 20).until(lambda d: d.find_elements(By.ID, 'website'))
        def message(op, **kwargs):
            return driver.execute_async_script("const done=arguments[arguments.length-1]; browser.runtime.sendMessage(arguments[0]).then(done,e=>done({ok:false,code:String(e)}));", {'channel': f'saarthi:ui:{op}', **kwargs})
        print('Firefox extension installed and UI opened.', flush=True)
        config = dict(serverUrl=f'http://127.0.0.1:{server.server_port}', localNer=False, visualMode='off', enhancedVision=False, maxSteps=40, maxMinutes=5)
        assert message('settings', settings=config)['ok']
        tab_id = int(WebDriverWait(driver, 10).until(lambda d: d.find_element(By.ID, 'website').get_attribute('value')))
        started = message('start', input=dict(tabId=tab_id, goal='Complete the scholarship application using my details and Computer Science.', profile=dict(name='Ananya Sharma', email='ananya.synthetic@example.com', phone='9876543210'), consent='confirm', completionRule='submit', expectedText='Application received'))
        assert started['ok'], started
        def terminal():
            state = message('state').get('task', {})
            return state if state.get('status') != 'running' else False
        approval = WebDriverWait(driver, 90, poll_frequency=0.5).until(lambda _: terminal())
        assert approval['status'] == 'needs_approval', (approval['status'], approval['message'])
        assert message('approve', profile={})['ok']
        completed = WebDriverWait(driver, 60, poll_frequency=0.5).until(lambda _: terminal())
        assert completed['status'] == 'completed', (completed['status'], completed['message'])
        raw = json.dumps(wire)
        for secret in ['Ananya Sharma', 'ananya.synthetic@example.com', '9876543210']: assert secret not in raw
        assert len([j for j in completed['journal'] if j['action']['type'] == 'SUBMIT']) == 1
        driver.save_screenshot(str(artifact / 'firefox-completed.png'))
        report = dict(browser=driver.capabilities.get('browserVersion'), status=completed['status'], requests=len(wire), metrics=completed['metrics'], checks=['installed extension', 'multi-page form', 'approval and resume', 'confirmation', 'no synthetic secret in requests', 'one submission'], planner='controlled fixture, not a live AI evaluation')
        driver.switch_to.window(site); assert '/confirmation' in driver.current_url
        driver.get('http://127.0.0.1:8766/scholarship'); driver.switch_to.window(ui)
        config['localNer'] = True
        assert message('settings', settings=config)['ok']
        offset = len(wire)
        print('Testing the real local NER model in Firefox.', flush=True)
        started = message('start', input=dict(tabId=tab_id, goal='Complete the scholarship application using my details and Computer Science.', profile=dict(name='Ananya Sharma', email='ananya.synthetic@example.com', phone='9876543210'), consent='task', completionRule='submit', expectedText='Application received'))
        assert started['ok'], started
        local_run = WebDriverWait(driver, 150, poll_frequency=0.5).until(lambda _: terminal())
        assert local_run['status'] == 'completed', (local_run['status'], local_run['message'])
        assert all(p['findings']['localNer'] for p in wire[offset:]) and len(wire) > offset
        report['checks'].append('real local NER with completed form')
        compute_tab = None
        for handle in driver.window_handles:
            driver.switch_to.window(handle)
            if driver.current_url.endswith('/compute.html'):
                compute_tab = handle
                driver.execute_script("const original=console.error; console.error=(...args)=>{ document.body.dataset.testError=args.map(e=>e?.message||String(e)).join(' '); original(...args); };")
        driver.switch_to.window(site); driver.get('http://127.0.0.1:8766/visual'); driver.switch_to.window(ui)
        print('Testing real local OCR and face detection in Firefox.', flush=True)
        visual = message('vision', tabId=tab_id)
        if not visual['ok'] and compute_tab:
            driver.switch_to.window(compute_tab)
            visual['diagnostic'] = driver.execute_script('return document.body.dataset.testError')
            driver.switch_to.window(ui)
        assert visual['ok'], visual
        assert visual['vision']['regions'] and 'test.person@example.com' in visual['vision']['text']
        report['checks'].append('real local OCR and face detector initialized; text redacted')
        report['localVisionMs'] = visual['vision']['durationMs']
        print('Testing the bundled Florence model in Firefox.', flush=True)
        config['enhancedVision'] = True
        assert message('settings', settings=config)['ok']
        enhanced = message('vision', tabId=tab_id)
        if not enhanced['ok'] and compute_tab:
            driver.switch_to.window(compute_tab)
            enhanced['diagnostic'] = driver.execute_script('return document.body.dataset.testError')
            driver.switch_to.window(ui)
        assert enhanced['ok'], enhanced
        assert len(enhanced['vision']['caption']) > 10
        report['checks'].append('real Florence image description')
        report['enhancedVisionMs'] = enhanced['vision']['durationMs']
        report['visionDevice'] = enhanced['vision']['device']
        driver.switch_to.window(site); driver.get('http://127.0.0.1:8766/portrait'); driver.switch_to.window(ui)
        face = message('vision', tabId=tab_id)
        assert face['ok'] and face['vision']['faces'] > 0, face.get('code', 'No face detected')
        report['checks'].append('positive face detection on the NASA test photograph')
        report['totalRequests'] = len(wire)
        for secret in ['Ananya Sharma', 'ananya.synthetic@example.com', '9876543210']: assert secret not in json.dumps(wire)
        (artifact / 'firefox-results.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
        print(json.dumps(report), flush=True)
    finally:
        if driver: driver.quit()
        server.shutdown(); demo.terminate(); demo.wait(timeout=10)

if __name__ == '__main__': run()
