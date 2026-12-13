import json, os, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from inference_v2 import get_essay_embedding, MODEL_PATH
TOKEN = Path('.inference-token').read_text().strip()
class Handler(BaseHTTPRequestHandler):
 def log_message(self, *args): pass
 def do_POST(self):
  if self.path != '/embed' or self.headers.get('Authorization') != 'Bearer '+TOKEN:
   self.send_error(403); return
  try:
   size=int(self.headers.get('Content-Length','0'))
   if size<1 or size>100000: raise ValueError('Invalid request size')
   text=json.loads(self.rfile.read(size))['text']
   if not isinstance(text,str) or len(text)>16000: raise ValueError('Invalid text')
   result={'embedding':get_essay_embedding(text),'calibration':json.loads((MODEL_PATH/'probability_calibration.json').read_text())}
   data=json.dumps(result).encode(); self.send_response(200)
  except ValueError as e:
   data=json.dumps({'error':str(e)}).encode(); self.send_response(422)
  except Exception:
   data=b'{"error":"Model inference failed"}'; self.send_response(500)
  self.send_header('Content-Type','application/json'); self.end_headers(); self.wfile.write(data)
HTTPServer(('0.0.0.0',4010),Handler).serve_forever()
