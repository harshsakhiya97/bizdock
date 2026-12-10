<?php
// https://bizdock.in/api/zoom-webhook.php — Zoom's event notifications (recordings, URL validation) and the app's
// deauthorization call. Zoom only accepts URLs on a verified domain (bizdock.in), so this passes each call on to
// BizDock's zoom-webhook function unchanged (same body and Zoom signature headers) and returns its answer to Zoom.
// Deployed with `npm run deploy:api` from the bizdock admin folder.
// ?account=<connection>: a client's own Zoom app (https://bizdock.in/api/zoom-webhook.php?account=…), signed with that
// account's Secret Token; else BizDock's own Zoom app (?via=bizdock), signed with its Secret Token
$account = isset($_GET['account']) ? preg_replace('/[^a-f0-9-]/i', '', $_GET['account']) : '';
$target = 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom-webhook?' . ($account !== '' ? 'account=' . $account : 'via=bizdock');
$method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';
$body = file_get_contents('php://input');

$in = function_exists('getallheaders') ? getallheaders() : array();
if (!$in) {
  foreach ($_SERVER as $k => $v) {
    if (strpos($k, 'HTTP_') === 0) $in[str_replace('_', '-', substr($k, 5))] = $v;
  }
  if (isset($_SERVER['CONTENT_TYPE'])) $in['Content-Type'] = $_SERVER['CONTENT_TYPE'];
}
$skip = array('host', 'content-length', 'connection', 'accept-encoding', 'cookie', 'expect', 'transfer-encoding');
$headers = array();
foreach ($in as $k => $v) {
  if (in_array(strtolower($k), $skip, true)) continue;
  $headers[] = $k . ': ' . $v;
}

$contentType = '';
$ch = curl_init($target);
curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
if ($method !== 'GET' && $method !== 'HEAD') curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
curl_setopt($ch, CURLOPT_TIMEOUT, 25);
curl_setopt($ch, CURLOPT_HEADERFUNCTION, function ($c, $line) use (&$contentType) {
  if (stripos($line, 'content-type:') === 0) $contentType = trim(substr($line, 13));
  return strlen($line);
});
$out = curl_exec($ch);
header('Cache-Control: no-store');
if ($out === false) {
  http_response_code(502);
  header('Content-Type: application/json');
  echo json_encode(array('error' => 'Could not reach BizDock right now.'));
  exit;
}
http_response_code(curl_getinfo($ch, CURLINFO_RESPONSE_CODE));
header('Content-Type: ' . ($contentType !== '' ? $contentType : 'application/json'));
echo $out;
