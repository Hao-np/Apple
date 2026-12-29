<?php
/**
 * SHSH 查询工具 · 接口网关
 * ---------------------------------------------------------------------------
 * 浏览器端受跨域（CORS）限制，无法直接读取爱思 / Cydia / TSS Saver 的响应，
 * 本文件只做「固定上游的透明转发」，不记录、不落盘任何 ECID 与查询内容。
 *
 * 对外动作（GET）：
 *   act=ping        网关自检
 *   act=i4_list     爱思 SHSH2 备份列表（3DES 加密参数由本文件在服务端生成）
 *   act=i4_shsh     爱思指定版本 SHSH 文件 + generator
 *   act=cydia_list  Cydia 已保存 SHSH 列表
 *   act=cydia_dl    Cydia 列表对应版本的 SHSH 文件下载（爱思 / TSS Saver 回源）
 *   act=tss_check   TSS Saver 存档目录检测
 *
 * 对外动作（POST）：
 *   act=shsh_upload 将上传的 SHSH 文件与设备信息转发到爱思服务器
 */

declare(strict_types=1);

error_reporting(0);
ini_set('display_errors', '0');

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, max-age=0');
header('X-Content-Type-Options: nosniff');

const I4_KEY      = '2015aisi1234sj7890smartflashi4pc';
const I4_BASE     = 'https://i4tool2.i4.cn/';
const I4_APP_VER  = '9.06.009';
const UPLOAD_MAX  = 25 * 1024 * 1024;
const CYDIA_CHECK = 'https://cydia.saurik.com/tss@home/api/check/';
const TSS_BASE    = 'https://stor.tsssaver.1conan.com/shsh/';
const USER_AGENT  = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/* ---------------------------------------------------------------------------
 * 基础输出
 * ------------------------------------------------------------------------- */

function respond(array $data, int $status = 200): void
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function fail(string $message, int $status = 400): void
{
    respond(['success' => false, 'message' => $message], $status);
}

/* ---------------------------------------------------------------------------
 * HTTP 客户端（仅访问上方写死的固定域名）
 * ------------------------------------------------------------------------- */

/**
 * @return array{body:string,code:int,error:string}
 */
function http_get(string $url, int $timeout = 25): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS      => 3,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_TIMEOUT        => $timeout,
        CURLOPT_USERAGENT      => USER_AGENT,
        CURLOPT_HTTPHEADER     => ['Accept: */*', 'Accept-Language: zh-CN,zh;q=0.9'],
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
    ]);
    $body = curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $err  = curl_error($ch);
    curl_close($ch);

    return ['body' => is_string($body) ? $body : '', 'code' => $code, 'error' => $err];
}

/**
 * 以二进制请求体 POST 固定上游（用于上传 SHSH 文件）。
 *
 * @return array{body:string,code:int,error:string}
 */
function http_post_binary(string $url, string $body, int $timeout = 60): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS      => 2,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_TIMEOUT        => $timeout,
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => $body,
        CURLOPT_USERAGENT      => USER_AGENT,
        CURLOPT_HTTPHEADER     => [
            'Content-Type: application/octet-stream',
            'Accept: */*',
            'Accept-Language: zh-CN,zh;q=0.9',
        ],
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
    ]);
    $res  = curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $err  = curl_error($ch);
    curl_close($ch);

    return ['body' => is_string($res) ? $res : '', 'code' => $code, 'error' => $err];
}

/* ---------------------------------------------------------------------------
 * ECID 解析：十进制 / 十六进制 → 十进制字符串（不依赖 64 位整数，避免精度丢失）
 * ------------------------------------------------------------------------- */

function dec_mul_small(string $dec, int $factor): string
{
    $carry = 0;
    $out   = '';
    for ($i = strlen($dec) - 1; $i >= 0; $i--) {
        $n     = ((int) $dec[$i]) * $factor + $carry;
        $carry = intdiv($n, 10);
        $out   = (string) ($n % 10) . $out;
    }
    return $carry > 0 ? ((string) $carry) . $out : $out;
}

function dec_add_small(string $dec, int $add): string
{
    $carry = $add;
    $out   = '';
    for ($i = strlen($dec) - 1; $i >= 0; $i--) {
        $n     = ((int) $dec[$i]) + $carry;
        $carry = intdiv($n, 10);
        $out   = (string) ($n % 10) . $out;
    }
    return $carry > 0 ? ((string) $carry) . $out : $out;
}

function hex_to_dec_str(string $hex): string
{
    $dec = '0';
    foreach (str_split(strtolower($hex)) as $ch) {
        $digit = strpos('0123456789abcdef', $ch);
        if ($digit === false) {
            return '';
        }
        $dec = dec_add_small(dec_mul_small($dec, 16), $digit);
    }
    $dec = ltrim($dec, '0');
    return $dec === '' ? '0' : $dec;
}

/**
 * 接受十进制或十六进制（可带 0x 前缀），返回规范化的十进制字符串；非法返回 null。
 */
function parse_ecid(string $raw): ?string
{
    $raw = trim($raw);
    if ($raw === '') {
        return null;
    }
    $isHex = false;
    if (stripos($raw, '0x') === 0) {
        $isHex = true;
        $raw   = substr($raw, 2);
    }
    if ($raw === '' || strlen($raw) > 32) {
        return null;
    }
    if (!$isHex && preg_match('/^[0-9]+$/', $raw)) {
        $dec = ltrim($raw, '0');
        $dec = $dec === '' ? '0' : $dec;
    } elseif (preg_match('/^[0-9a-fA-F]+$/', $raw)) {
        $dec = hex_to_dec_str($raw);
    } else {
        return null;
    }
    if ($dec === '' || strlen($dec) > 20) {
        return null;
    }
    return $dec;
}

/**
 * 十进制字符串 → 爱思接口需要的整数（超过 PHP 有符号 64 位范围则拒绝）。
 */
function ecid_to_int(string $dec): ?int
{
    if (strlen($dec) > 19) {
        return null;
    }
    if (strlen($dec) === 19 && strcmp($dec, '9223372036854775807') > 0) {
        return null;
    }
    return (int) $dec;
}

/* ---------------------------------------------------------------------------
 * 爱思（i4）3DES 参数
 * ------------------------------------------------------------------------- */

function i4_encrypt_param(array $payload): string
{
    $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $key  = substr(I4_KEY, 0, 24);
    // 与前端 3des.js 保持一致：3DES-ECB + PKCS7 + Base64
    $raw  = openssl_encrypt($json, 'des-ede3', $key, OPENSSL_RAW_DATA);
    if ($raw === false) {
        fail('服务端加密组件不可用（需要 OpenSSL 扩展）', 500);
    }
    return base64_encode($raw);
}

function i4_build_url(string $path, string $param): string
{
    return I4_BASE . $path . '?param=' . rawurlencode($param);
}

/**
 * 向爱思请求数据，返回解析后的数组；失败返回 null。
 */
function i4_call(string $path, array $payload, int $timeout = 25): ?array
{
    $param = i4_encrypt_param($payload);
    $res   = http_get(i4_build_url($path, $param), $timeout);
    if ($res['code'] !== 200 || $res['body'] === '') {
        return null;
    }
    $json = json_decode($res['body'], true);
    return is_array($json) ? $json : null;
}

/* ---------------------------------------------------------------------------
 * TSS Saver 存档目录检测
 * ------------------------------------------------------------------------- */

function parse_tss_versions(string $html): array
{
    // 目录列表里的版本文件夹形如 href="12.0.1/"，排除上一级与带参数的链接
    preg_match_all('/href="([^"?#]+)\/"/i', $html, $m);
    $versions = [];
    foreach ($m[1] as $name) {
        $name = html_entity_decode($name, ENT_QUOTES, 'UTF-8');
        if ($name === '..' || strpos($name, '/') !== false || strpos($name, ':') !== false) {
            continue;
        }
        if (preg_match('/^[0-9][0-9A-Za-z._~+\-]*$/', $name)) {
            $versions[$name] = true;
        }
    }
    return array_keys($versions);
}

function tss_check(string $dec): array
{
    $url = TSS_BASE . rawurlencode($dec) . '/';
    $res = http_get($url, 12);
    $versions = [];
    if ($res['code'] === 200 && $res['body'] !== '') {
        $versions = parse_tss_versions($res['body']);
    }
    return [
        'exists'   => count($versions) > 0,
        'versions' => $versions,
        'url'      => $url,
    ];
}

/* ---------------------------------------------------------------------------
 * 动作：爱思
 * ------------------------------------------------------------------------- */

function action_i4_list(): void
{
    $ecid  = parse_ecid((string) ($_GET['ecid'] ?? ''));
    $model = trim((string) ($_GET['model'] ?? ''));

    if ($ecid === null) {
        fail('ECID 格式不正确，请输入十进制数字或十六进制字符');
    }
    if (!preg_match('/^[A-Za-z]{3,10}\d+,\d{1,2}$/', $model)) {
        fail('设备型号不正确');
    }
    $intEcid = ecid_to_int($ecid);
    if ($intEcid === null) {
        fail('ECID 超出 64 位范围，无法查询');
    }

    $json = i4_call('requestBackupSHSHList.xhtml', [
        'ecid'  => $intEcid,
        'model' => $model,
        'time'  => (int) round(microtime(true) * 1000),
    ]);

    if ($json === null) {
        fail('爱思服务器无响应，请稍后重试', 502);
    }
    if (isset($json['success']) && $json['success'] === false) {
        fail('爱思服务器返回异常：' . (string) ($json['message'] ?? '未知错误'), 502);
    }

    $items = [];
    if (isset($json['list']) && is_array($json['list'])) {
        foreach ($json['list'] as $row) {
            if (!is_array($row) || !isset($row['ios']) || !is_string($row['ios'])) {
                continue;
            }
            $ios = trim($row['ios']);
            if ($ios === '' || strlen($ios) > 48) {
                continue;
            }
            $items[] = [
                'ios'   => $ios,
                'order' => isset($row['ios_order']) && is_string($row['ios_order']) ? $row['ios_order'] : '',
            ];
        }
    }

    $tss = ['exists' => false, 'versions' => [], 'url' => TSS_BASE . $ecid . '/'];
    if (count($items) > 0) {
        $tss = tss_check($ecid);
    }

    respond([
        'success'  => true,
        'ecid'     => $ecid,
        'model'    => $model,
        'items'    => $items,
        'total'    => count($items),
        'tsssaver' => $tss,
    ]);
}

function action_i4_shsh(): void
{
    $ecid  = parse_ecid((string) ($_GET['ecid'] ?? ''));
    $model = trim((string) ($_GET['model'] ?? ''));
    $ios   = trim((string) ($_GET['ios'] ?? ''));

    if ($ecid === null) {
        fail('ECID 格式不正确');
    }
    if (!preg_match('/^[A-Za-z]{3,10}\d+,\d{1,2}$/', $model)) {
        fail('设备型号不正确');
    }
    if (!preg_match('/^\d[\w.~+\-]*\([0-9A-Za-z]{2,14}\)$/', $ios)) {
        fail('iOS 版本参数不正确');
    }
    $intEcid = ecid_to_int($ecid);
    if ($intEcid === null) {
        fail('ECID 超出 64 位范围，无法查询');
    }

    $payload = [
        'ecid'  => $intEcid,
        'model' => $model,
        'time'  => (int) round(microtime(true) * 1000),
        'ios'   => $ios,
    ];
    $param = i4_encrypt_param($payload);
    $res   = http_get(i4_build_url('downloadConvertSHSH.xhtml', $param), 30);

    if ($res['code'] !== 200 || $res['body'] === '') {
        fail('爱思 SHSH 接口无响应，请稍后重试', 502);
    }
    $json = json_decode($res['body'], true);
    if (!is_array($json)) {
        fail('爱思返回内容解析失败', 502);
    }
    $content = isset($json['shsh']) && is_string($json['shsh']) ? $json['shsh'] : '';
    if (empty($json['success']) || $content === '') {
        fail('该版本 SHSH 获取失败：' . (string) ($json['message'] ?? '服务器未返回文件'), 404);
    }

    $generator = '未知 generator';
    if (preg_match('/<key>generator<\/key>\s*<string>([^<]*)<\/string>/', $content, $m)) {
        $generator = trim($m[1]);
    }

    respond([
        'success'   => true,
        'generator' => $generator,
        'content'   => $content,
        'sourceUrl' => i4_build_url('downloadConvertSHSH.xhtml', $param),
    ]);
}

/* ---------------------------------------------------------------------------
 * 动作：SHSH 上传（转发到爱思服务器）
 * ------------------------------------------------------------------------- */

function action_shsh_upload(): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        fail('请使用 POST 上传 SHSH 文件', 405);
    }

    $file = $_FILES['shsh'] ?? null;
    if (!is_array($file) || !isset($file['error'])) {
        fail('未收到 SHSH 文件');
    }
    $errCode = (int) $file['error'];
    if ($errCode !== UPLOAD_ERR_OK) {
        $msg = $errCode === UPLOAD_ERR_INI_SIZE || $errCode === UPLOAD_ERR_FORM_SIZE
            ? 'SHSH 文件超过服务器允许的大小'
            : 'SHSH 文件上传失败（错误码 ' . $errCode . '）';
        fail($msg, 413);
    }
    $size = (int) ($file['size'] ?? 0);
    if ($size <= 0) {
        fail('SHSH 文件为空');
    }
    if ($size > UPLOAD_MAX) {
        fail('SHSH 文件过大（上限 25 MB）', 413);
    }
    $tmp = (string) ($file['tmp_name'] ?? '');
    if ($tmp === '' || !is_uploaded_file($tmp)) {
        fail('SHSH 文件上传无效');
    }
    $body = file_get_contents($tmp);
    if (!is_string($body) || $body === '') {
        fail('读取 SHSH 文件失败');
    }

    $ecid = parse_ecid((string) ($_POST['ecid'] ?? ''));
    if ($ecid === null) {
        fail('ECID 格式不正确，请输入十进制数字或十六进制字符');
    }
    $intEcid = ecid_to_int($ecid);
    if ($intEcid === null) {
        fail('ECID 超出 64 位范围，无法上传');
    }

    $model = trim((string) ($_POST['model'] ?? ''));
    if (!preg_match('/^[A-Za-z]{3,10}\d+,\d{1,2}$/', $model)) {
        fail('设备型号不正确，例如 iPhone8,2');
    }

    $version = trim((string) ($_POST['ios'] ?? ''));
    if (!preg_match('/^\d{1,2}(\.\d{1,2}){1,2}$/', $version)) {
        fail('iOS 版本格式不正确，例如 9.2 或 12.2');
    }
    $build = strtoupper(trim((string) ($_POST['build'] ?? '')));
    if (!preg_match('/^[0-9A-Za-z]{3,16}$/', $build)) {
        fail('Build 格式不正确，例如 13C75');
    }

    $iosLabel = $version . '(' . $build . ')';
    $payload  = [
        'ecid'       => $intEcid,
        'model'      => $model,
        'ios'        => $iosLabel,
        'build'      => $build,
        'appversion' => I4_APP_VER,
    ];

    $res  = http_post_binary(i4_build_url('uploadSHSH.xhtml', i4_encrypt_param($payload)), $body, 60);
    if ($res['code'] !== 200 || $res['body'] === '') {
        fail('爱思服务器无响应，请稍后重试', 502);
    }
    $json = json_decode($res['body'], true);
    if (!is_array($json)) {
        fail('爱思服务器返回异常', 502);
    }
    if (empty($json['success'])) {
        $msg = isset($json['message']) ? trim((string) $json['message']) : '';
        fail('爱思服务器拒绝上传' . ($msg !== '' ? '（' . $msg . '）' : ''), 502);
    }

    // 上传后回查列表，确认该版本已能被爱思查询到
    $verified = false;
    $list = i4_call('requestBackupSHSHList.xhtml', [
        'ecid'  => $intEcid,
        'model' => $model,
        'time'  => (int) round(microtime(true) * 1000),
    ], 20);
    if ($list && isset($list['list']) && is_array($list['list'])) {
        $target = preg_replace('/\s+/', '', $iosLabel);
        foreach ($list['list'] as $row) {
            if (isset($row['ios']) && preg_replace('/\s+/', '', (string) $row['ios']) === $target) {
                $verified = true;
                break;
            }
        }
    }

    respond([
        'success'  => true,
        'verified' => $verified,
        'ecid'     => $ecid,
        'model'    => $model,
        'ios'      => $iosLabel,
        'message'  => $verified ? 'SHSH 上传成功' : '已提交到爱思服务器，但列表中暂未查到该版本',
    ]);
}

/* ---------------------------------------------------------------------------
 * 动作：Cydia
 * ------------------------------------------------------------------------- */

function action_cydia_list(): void
{
    $ecid = parse_ecid((string) ($_GET['ecid'] ?? ''));
    if ($ecid === null) {
        fail('ECID 格式不正确，请输入十进制数字或十六进制字符');
    }

    $res = http_get(CYDIA_CHECK . rawurlencode($ecid), 25);
    if ($res['code'] !== 200) {
        fail('Cydia 接口无响应，请稍后重试', 502);
    }
    $json = json_decode($res['body'], true);
    if (!is_array($json)) {
        fail('Cydia 返回内容解析失败', 502);
    }

    $items = [];
    $seen  = [];
    foreach ($json as $row) {
        if (!is_array($row)) {
            continue;
        }
        $model    = isset($row['model']) ? (string) $row['model'] : '';
        $firmware = isset($row['firmware']) ? (string) $row['firmware'] : '';
        $build    = isset($row['build']) ? (string) $row['build'] : '';
        if ($model === '' || $firmware === '') {
            continue;
        }
        $dedupeKey = $model . '|' . $firmware . '|' . $build;
        if (isset($seen[$dedupeKey])) {
            continue;
        }
        $seen[$dedupeKey] = true;
        $items[] = [
            'model'    => $model,
            'firmware' => $firmware,
            'build'    => $build,
        ];
    }

    respond([
        'success' => true,
        'ecid'    => $ecid,
        'items'   => $items,
        'total'   => count($items),
    ]);
}

/**
 * 在 TSS Saver 的存档目录里找指定版本下的 .shsh/.shsh2 文件并下载。
 * 找到返回文件内容，否则返回 null。
 */
function tss_find_blob(string $dec, string $firmware): ?string
{
    $dirUrl = TSS_BASE . rawurlencode($dec) . '/' . rawurlencode($firmware) . '/';
    $dirRes = http_get($dirUrl, 12);
    if ($dirRes['code'] !== 200 || $dirRes['body'] === '') {
        return null;
    }

    preg_match_all('/href="([^"?#]+)\/"/i', $dirRes['body'], $m);
    $subDirs = [];
    foreach ($m[1] as $name) {
        $name = html_entity_decode($name, ENT_QUOTES, 'UTF-8');
        if ($name === '..' || strpos($name, '/') !== false || strpos($name, ':') !== false) {
            continue;
        }
        $subDirs[] = $name;
    }
    if (count($subDirs) === 0) {
        return null;
    }
    // 优先 noapnonce 目录，其次任意 apnonce 目录
    usort($subDirs, static function (string $a, string $b): int {
        return ($a === 'noapnonce' ? 0 : 1) <=> ($b === 'noapnonce' ? 0 : 1);
    });

    foreach (array_slice($subDirs, 0, 3) as $sub) {
        $list = http_get($dirUrl . rawurlencode($sub) . '/', 12);
        if ($list['code'] !== 200 || $list['body'] === '') {
            continue;
        }
        if (preg_match('/href="([^"?#]+\.shsh2?)"/i', $list['body'], $fm)) {
            $fileUrl = $dirUrl . rawurlencode($sub) . '/' . rawurlencode(html_entity_decode($fm[1], ENT_QUOTES, 'UTF-8'));
            $file    = http_get($fileUrl, 20);
            if ($file['code'] === 200 && $file['body'] !== '' && stripos($file['body'], '<plist') !== false) {
                return $file['body'];
            }
        }
    }
    return null;
}

function action_cydia_dl(): void
{
    $ecid     = parse_ecid((string) ($_GET['ecid'] ?? ''));
    $model    = trim((string) ($_GET['model'] ?? ''));
    $firmware = trim((string) ($_GET['firmware'] ?? ''));
    $build    = trim((string) ($_GET['build'] ?? ''));

    if ($ecid === null || !preg_match('/^[A-Za-z]{3,10}\d+,\d{1,2}$/', $model)
        || !preg_match('/^[0-9A-Za-z.~+\-]{1,20}$/', $firmware)
        || !preg_match('/^[0-9A-Za-z]{0,20}$/', $build)) {
        fail('下载参数不正确');
    }

    $blob = null;

    // 1. 优先回源爱思（文件名、格式与爱思端源文件一致）
    $intEcid = ecid_to_int($ecid);
    if ($intEcid !== null) {
        $ios = $build !== '' ? $firmware . '(' . $build . ')' : $firmware;
        if (preg_match('/^\d[\w.~+\-]*\([0-9A-Za-z]{2,14}\)$/', $ios)) {
            $json = i4_call('downloadConvertSHSH.xhtml', [
                'ecid'  => $intEcid,
                'model' => $model,
                'time'  => (int) round(microtime(true) * 1000),
                'ios'   => $ios,
            ], 30);
            if (is_array($json) && !empty($json['success']) && !empty($json['shsh']) && is_string($json['shsh'])) {
                $blob = $json['shsh'];
            }
        }
    }

    // 2. 爱思没有该版本时，回源 TSS Saver 的存档文件
    if ($blob === null) {
        $blob = tss_find_blob($ecid, $firmware);
    }

    if ($blob === null) {
        fail('未找到该版本的 SHSH 文件（爱思与 TSS Saver 均无可用下载）', 404);
    }

    $filename = preg_replace('/[^A-Za-z0-9_.\-]/', '_', $ecid . '_' . $model . '_' . $firmware . ($build !== '' ? '_' . $build : '')) . '.shsh';

    header('Content-Type: application/octet-stream');
    header('Content-Disposition: attachment; filename="' . $filename . '"');
    header('Content-Length: ' . strlen($blob));
    header('Cache-Control: no-store, max-age=0');
    echo $blob;
    exit;
}

/* ---------------------------------------------------------------------------
 * 路由
 * ------------------------------------------------------------------------- */

$action = isset($_GET['act']) ? (string) $_GET['act'] : '';

switch ($action) {
    case 'ping':
        respond([
            'ok'      => true,
            'service' => 'shsh-gateway',
            'php'     => PHP_VERSION,
            'curl'    => function_exists('curl_init'),
            'openssl' => function_exists('openssl_encrypt'),
        ]);
        // no break

    case 'i4_list':
        action_i4_list();
        // no break

    case 'i4_shsh':
        action_i4_shsh();
        // no break

    case 'shsh_upload':
        action_shsh_upload();
        // no break

    case 'cydia_list':
        action_cydia_list();
        // no break

    case 'cydia_dl':
        action_cydia_dl();
        // no break

    case 'tss_check':
        $ecid = parse_ecid((string) ($_GET['ecid'] ?? ''));
        if ($ecid === null) {
            fail('ECID 格式不正确，请输入十进制数字或十六进制字符');
        }
        $tss = tss_check($ecid);
        respond([
            'success'  => true,
            'ecid'     => $ecid,
            'exists'   => $tss['exists'],
            'versions' => $tss['versions'],
            'url'      => $tss['url'],
        ]);
        // no break

    default:
        fail('未知操作', 404);
}
