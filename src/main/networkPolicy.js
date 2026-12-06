'use strict';

function isPrivateIP(ip) {
  if (typeof ip !== 'string' || !ip.trim()) return false;
  ip = ip.trim().replace(/^::ffff:/i, '').toLowerCase();
  if (ip === '127.0.0.1' || ip === '::1' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
  const match = ip.match(/^(\d+)\.(\d+)\./);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// pairinfo ne peut être divulgué qu'à un peer LAN réel, même sans en-tête de proxy.
function allowPairInfo(socketRemoteAddress, cloudflareConnectingIP) {
  const socketIP = typeof socketRemoteAddress === 'string'
    ? socketRemoteAddress.replace(/^::ffff:/i, '').trim()
    : '';
  const forwardedIP = String(cloudflareConnectingIP || '').split(',')[0].trim();
  // Les tunnels publics (SSH/Pinggy, entre autres) se connectent à l'origine
  // via 127.0.0.1. Un peer loopback n'est donc pas une preuve d'origine LAN.
  const loopback = socketIP === '::1' || socketIP.startsWith('127.');
  return !loopback && isPrivateIP(socketIP) && (!forwardedIP || isPrivateIP(forwardedIP));
}

module.exports = { isPrivateIP, allowPairInfo };
