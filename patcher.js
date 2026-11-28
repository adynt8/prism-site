// Pillar's patcher, for the browser. Adds Prism.dylib to a decrypted Discord
// IPA the same way tools/prism-patch.py in adynt8/prism-loader does:
//
//   1. refuses the IPA if anything in it is still FairPlay-encrypted
//   2. drops the old signature files and everything outside Payload/
//      (iTunesMetadata.plist carries the Apple ID that bought the app)
//   3. optionally drops app extensions
//   4. adds Frameworks/Prism.dylib and a load command for it
//   5. edits Info.plist (Files app access, local-network exception)
//
// Everything happens in this page. The IPA is read from the device and the
// result is handed back to the device; nothing is uploaded.
//
// An IPA is a zip. Files that don't change are copied across exactly as they
// are in the original, still compressed, so only the main executable and
// Info.plist are ever unpacked. That keeps memory low enough for a phone.
(function (root) {
  "use strict";

  var DYLIB_NAME = "Prism.dylib";
  var LOAD_PATH = "@executable_path/Frameworks/" + DYLIB_NAME;
  var DISCORD_BUNDLE_ID = "com.hammerandchisel.discord";
  var LOCAL_NETWORK_REASON = "Pillar uses your local network to load plugins from a development server on your computer.";

  var MH_MAGIC_64 = 0xfeedfacf;
  var MH_MAGIC = 0xfeedface;
  var FAT_MAGIC = 0xcafebabe;
  var FAT_MAGIC_64 = 0xcafebabf;
  var CPU_TYPE_ARM64 = 0x0100000c;
  var MH_EXECUTE = 2;
  var MH_DYLIB = 6;
  var LC_SEGMENT_64 = 0x19;
  var LC_LOAD_DYLIB = 0xc;
  var LC_LOAD_WEAK_DYLIB = 0x80000018;
  var LC_CODE_SIGNATURE = 0x1d;
  var LC_ENCRYPTION_INFO = 0x21;
  var LC_ENCRYPTION_INFO_64 = 0x2c;
  var HEADER_64 = 32;
  var PAGE = 0x4000;

  function PatchError(message) {
    var e = new Error(message);
    e.name = "PatchError";
    return e;
  }

  // ------------------------------------------------------------ small helpers

  var utf8 = new TextEncoder();
  var fromUtf8 = new TextDecoder("utf-8");

  function view(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  function u64(dv, at) {
    // Sizes and offsets here are far below 2^53.
    return dv.getUint32(at, true) + dv.getUint32(at + 4, true) * 4294967296;
  }
  function setU64(dv, at, value) {
    dv.setUint32(at, value >>> 0, true);
    dv.setUint32(at + 4, Math.floor(value / 4294967296), true);
  }
  function concat(chunks, total) {
    var out = new Uint8Array(total);
    var at = 0;
    chunks.forEach(function (c) {
      out.set(c, at);
      at += c.length;
    });
    return out;
  }

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();
  /** Running CRC-32: start with 0xFFFFFFFF, finish with (crc ^ 0xFFFFFFFF) >>> 0. */
  function crcUpdate(crc, bytes) {
    for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return crc;
  }
  function crc32(bytes) {
    return (crcUpdate(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
  }

  async function blobBytes(blob) {
    return new Uint8Array(await blob.arrayBuffer());
  }

  /** Runs bytes through a (de)compression stream and returns what comes out. */
  async function through(stream, bytes) {
    var writer = stream.writable.getWriter();
    var chunks = [];
    var total = 0;
    var reading = (async function () {
      var reader = stream.readable.getReader();
      for (;;) {
        var r = await reader.read();
        if (r.done) break;
        chunks.push(r.value);
        total += r.value.length;
      }
    })();
    await writer.write(bytes);
    await writer.close();
    await reading;
    return concat(chunks, total);
  }
  function deflate(bytes) {
    return through(new CompressionStream("deflate-raw"), bytes);
  }

  // ------------------------------------------------------------ reading the zip

  var SIG_LOCAL = 0x04034b50;
  var SIG_CENTRAL = 0x02014b50;
  var SIG_END = 0x06054b50;
  var SIG_END64 = 0x06064b50;
  var SIG_END64_LOCATOR = 0x07064b50;

  /** Reads the zip's table of contents. Returns { entries, directoryOffset }. */
  async function readZip(file) {
    if (file.size < 22) throw PatchError("That isn't an IPA (it's too small to be a zip file)");
    if (file.size >= 0xfff00000) throw PatchError("This IPA is over 4 GB, which this page can't handle. Use the patch script instead.");
    var tailSize = Math.min(file.size, 22 + 65535 + 20);
    var tail = await blobBytes(file.slice(file.size - tailSize));
    var tv = view(tail);
    var end = -1;
    for (var i = tail.length - 22; i >= 0; i--) {
      if (tv.getUint32(i, true) === SIG_END && i + 22 + tv.getUint16(i + 20, true) <= tail.length) {
        end = i;
        break;
      }
    }
    if (end < 0) throw PatchError("That isn't an IPA (no zip directory found)");
    var count = tv.getUint16(end + 10, true);
    var dirSize = tv.getUint32(end + 12, true);
    var dirOffset = tv.getUint32(end + 16, true);
    if (count === 0xffff || dirOffset === 0xffffffff || dirSize === 0xffffffff) {
      // Zip64: the real numbers are in a second record just before this one.
      var loc = end - 20;
      if (loc < 0 || tv.getUint32(loc, true) !== SIG_END64_LOCATOR) throw PatchError("This IPA's zip directory can't be read");
      var end64 = u64(tv, loc + 8);
      var rec = await blobBytes(file.slice(end64, end64 + 56));
      var rv = view(rec);
      if (rec.length < 56 || rv.getUint32(0, true) !== SIG_END64) throw PatchError("This IPA's zip directory can't be read");
      count = u64(rv, 32);
      dirSize = u64(rv, 40);
      dirOffset = u64(rv, 48);
    }
    if (dirOffset + dirSize > file.size) throw PatchError("This IPA is cut short (the download may not have finished)");
    var dir = await blobBytes(file.slice(dirOffset, dirOffset + dirSize));
    var dv = view(dir);
    var entries = [];
    var at = 0;
    for (var n = 0; n < count; n++) {
      if (at + 46 > dir.length || dv.getUint32(at, true) !== SIG_CENTRAL) throw PatchError("This IPA's zip directory is damaged");
      var nameLen = dv.getUint16(at + 28, true);
      var extraLen = dv.getUint16(at + 30, true);
      var commentLen = dv.getUint16(at + 32, true);
      var size = 46 + nameLen + extraLen + commentLen;
      if (at + size > dir.length) throw PatchError("This IPA's zip directory is damaged");
      var entry = {
        name: fromUtf8.decode(dir.subarray(at + 46, at + 46 + nameLen)),
        flags: dv.getUint16(at + 8, true),
        method: dv.getUint16(at + 10, true),
        crc: dv.getUint32(at + 16, true),
        csize: dv.getUint32(at + 20, true),
        usize: dv.getUint32(at + 24, true),
        mode: (dv.getUint32(at + 38, true) >>> 16) & 0xffff,
        offset: dv.getUint32(at + 42, true),
        record: dir.subarray(at, at + size),
      };
      if (entry.csize === 0xffffffff || entry.usize === 0xffffffff || entry.offset === 0xffffffff) {
        throw PatchError("This IPA holds a file over 4 GB, which this page can't handle. Use the patch script instead.");
      }
      if (entry.flags & 1) throw PatchError("This IPA is password-protected");
      entries.push(entry);
      at += size;
    }
    return { entries: entries, directoryOffset: dirOffset };
  }

  /** The stored (still compressed) bytes of an entry, as a slice of the file. */
  async function storedData(file, entry) {
    var head = await blobBytes(file.slice(entry.offset, entry.offset + 30));
    var hv = view(head);
    if (head.length < 30 || hv.getUint32(0, true) !== SIG_LOCAL) throw PatchError("This IPA is damaged (" + entry.name + ")");
    var start = entry.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    return file.slice(start, start + entry.csize);
  }

  /** A stream of an entry's unpacked bytes. */
  async function openEntry(file, entry) {
    var data = await storedData(file, entry);
    if (entry.method === 0) return data.stream();
    if (entry.method !== 8) throw PatchError("This IPA uses a kind of compression this page can't read (" + entry.name + ")");
    return data.stream().pipeThrough(new DecompressionStream("deflate-raw"));
  }

  /** Up to `limit` unpacked bytes from the start of an entry. */
  async function readStart(file, entry, limit) {
    var reader = (await openEntry(file, entry)).getReader();
    var chunks = [];
    var total = 0;
    try {
      while (total < limit) {
        var r = await reader.read();
        if (r.done) break;
        chunks.push(r.value);
        total += r.value.length;
      }
    } finally {
      reader.cancel().catch(function () {});
    }
    var all = concat(chunks, total);
    return all.length > limit ? all.subarray(0, limit) : all;
  }

  async function readAll(file, entry) {
    if (entry.usize > 64 * 1024 * 1024) throw PatchError(entry.name + " is unexpectedly large");
    return readStart(file, entry, entry.usize + 1);
  }

  // ------------------------------------------------------------ Mach-O

  /** Walks the load commands of a thin 64-bit slice that starts at `off` in `buf`. */
  function commands(buf, off) {
    var dv = view(buf);
    var ncmds = dv.getUint32(off + 16, true);
    var sizeofcmds = dv.getUint32(off + 20, true);
    var out = [];
    var p = off + HEADER_64;
    var end = p + sizeofcmds;
    for (var i = 0; i < ncmds; i++) {
      if (p + 8 > end || p + 8 > buf.length) throw PatchError("load commands are cut short");
      var cmd = dv.getUint32(p, true);
      var cmdsize = dv.getUint32(p + 4, true);
      if (cmdsize < 8 || p + cmdsize > end) throw PatchError("a load command is malformed");
      out.push({ p: p, cmd: cmd, size: cmdsize });
      p += cmdsize;
    }
    return out;
  }

  /** FairPlay's "still encrypted" flag for the slice at `off`, if its header is within `buf`. */
  function cryptidOf(buf, off) {
    var dv = view(buf);
    if (off + HEADER_64 > buf.length) return 0;
    var magic = dv.getUint32(off, true);
    if (magic !== MH_MAGIC_64 && magic !== MH_MAGIC) return 0;
    var headerSize = magic === MH_MAGIC_64 ? 32 : 28;
    var ncmds = dv.getUint32(off + 16, true);
    var p = off + headerSize;
    for (var i = 0; i < ncmds; i++) {
      if (p + 8 > buf.length) break;
      var cmd = dv.getUint32(p, true);
      var size = dv.getUint32(p + 4, true);
      if (size < 8) break;
      if ((cmd === LC_ENCRYPTION_INFO || cmd === LC_ENCRYPTION_INFO_64) && p + 20 <= buf.length) return dv.getUint32(p + 16, true);
      p += size;
    }
    return 0;
  }

  /** Slice offsets of a thin or fat Mach-O, or null if `buf` isn't one. */
  function sliceOffsets(buf) {
    if (buf.length < 8) return null;
    var dv = view(buf);
    var be = dv.getUint32(0, false);
    if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
      var count = dv.getUint32(4, false);
      // Java class files share this magic; they never have this few "architectures" with sane offsets.
      if (count === 0 || count > 16) return null;
      var out = [];
      for (var i = 0; i < count; i++) {
        var at = 8 + i * (be === FAT_MAGIC ? 20 : 32);
        if (at + 16 > buf.length) return null;
        out.push(be === FAT_MAGIC ? dv.getUint32(at + 8, false) : dv.getUint32(at + 12, false));
      }
      return out;
    }
    var le = dv.getUint32(0, true);
    return le === MH_MAGIC_64 || le === MH_MAGIC ? [0] : null;
  }

  function checkDylib(dylib) {
    var offs = sliceOffsets(dylib);
    if (!offs) throw PatchError("Prism.dylib didn't download properly (it isn't a Mach-O file)");
    var dv = view(dylib);
    var arm64 = offs.filter(function (o) {
      return o + HEADER_64 <= dylib.length && dv.getUint32(o, true) === MH_MAGIC_64 && dv.getInt32(o + 4, true) === CPU_TYPE_ARM64;
    });
    if (!arm64.length) throw PatchError("Prism.dylib has no arm64 part");
    arm64.forEach(function (o) {
      if (dv.getUint32(o + 12, true) !== MH_DYLIB) throw PatchError("Prism.dylib is not a dynamic library");
    });
  }

  /**
   * Patches the start of the main executable (a thin arm64 Mach-O) in place:
   * removes the old code signature's load command and adds one for Pillar.
   * `head` must hold the whole header and load commands plus some padding.
   * Returns { added, keep } where keep is how many bytes of the file to keep
   * (less than `total` when the old signature at the end is dropped).
   */
  function patchHeader(head, total) {
    var dv = view(head);
    if (dv.getUint32(0, true) !== MH_MAGIC_64) throw PatchError("the main executable is not a 64-bit Mach-O file");
    if (dv.getInt32(4, true) !== CPU_TYPE_ARM64) throw PatchError("the main executable has no arm64 part");
    if (dv.getUint32(12, true) !== MH_EXECUTE) throw PatchError("the main executable is not an executable");
    if (cryptidOf(head, 0)) throw PatchError("ENCRYPTED");

    var keep = total;
    var cmds = commands(head, 0);
    var sig = cmds.filter(function (c) { return c.cmd === LC_CODE_SIGNATURE; })[0];
    if (sig) {
      var dataoff = dv.getUint32(sig.p + 8, true);
      var datasize = dv.getUint32(sig.p + 12, true);
      var ncmds = dv.getUint32(16, true);
      var sizeofcmds = dv.getUint32(20, true);
      var end = HEADER_64 + sizeofcmds;
      // Shift the commands after it down, and zero what that frees.
      head.copyWithin(sig.p, sig.p + sig.size, end);
      head.fill(0, end - sig.size, end);
      dv.setUint32(16, ncmds - 1, true);
      dv.setUint32(20, sizeofcmds - sig.size, true);
      if (dataoff + datasize === total) {
        // The signature is the last thing in the file: drop it, and shrink __LINKEDIT to match.
        commands(head, 0).forEach(function (c) {
          if (c.cmd !== LC_SEGMENT_64) return;
          var name = fromUtf8.decode(head.subarray(c.p + 8, c.p + 24)).replace(/\0.*$/, "");
          if (name !== "__LINKEDIT") return;
          var filesize = dataoff - u64(dv, c.p + 40);
          setU64(dv, c.p + 32, Math.ceil(filesize / PAGE) * PAGE);
          setU64(dv, c.p + 48, filesize);
        });
        keep = dataoff;
      }
    }

    cmds = commands(head, 0);
    var already = cmds.some(function (c) {
      if (c.cmd !== LC_LOAD_DYLIB && c.cmd !== LC_LOAD_WEAK_DYLIB) return false;
      var nameOff = dv.getUint32(c.p + 8, true);
      return fromUtf8.decode(head.subarray(c.p + nameOff, c.p + c.size)).replace(/\0.*$/, "") === LOAD_PATH;
    });
    if (already) return { added: false, keep: keep };

    // Free room between the load commands and the first real data.
    var first = keep;
    cmds.forEach(function (c) {
      if (c.cmd !== LC_SEGMENT_64) return;
      var fileoff = u64(dv, c.p + 40);
      var filesize = u64(dv, c.p + 48);
      if (filesize && fileoff) first = Math.min(first, fileoff);
      var nsects = dv.getUint32(c.p + 64, true);
      for (var i = 0; i < nsects; i++) {
        var s = c.p + 72 + i * 80;
        var size = u64(dv, s + 40);
        var offset = dv.getUint32(s + 48, true);
        if (offset && size) first = Math.min(first, offset);
      }
    });
    var name = utf8.encode(LOAD_PATH + "\0");
    var cmdsize = Math.ceil((24 + name.length) / 8) * 8;
    var count = dv.getUint32(16, true);
    var used = dv.getUint32(20, true);
    var space = first - (HEADER_64 + used);
    if (space < cmdsize) {
      throw PatchError("there isn't enough free room in the app's header for Pillar's entry (" + space + " bytes free, " + cmdsize + " needed)");
    }
    var at = HEADER_64 + used;
    if (at + cmdsize > head.length) throw PatchError("the app's header is larger than expected");
    for (var j = at; j < at + cmdsize; j++) {
      if (head[j]) throw PatchError("the app's header padding isn't empty, so Pillar won't write into it");
    }
    dv.setUint32(at, LC_LOAD_DYLIB, true);
    dv.setUint32(at + 4, cmdsize, true);
    dv.setUint32(at + 8, 24, true); // where the name starts
    dv.setUint32(at + 12, 2, true); // timestamp
    dv.setUint32(at + 16, 0, true); // current version
    dv.setUint32(at + 20, 0, true); // compatibility version
    head.set(name, at + 24);
    dv.setUint32(16, count + 1, true);
    dv.setUint32(20, used + cmdsize, true);
    return { added: true, keep: keep };
  }

  /**
   * Streams the main executable through the header patch and recompresses it.
   * Returns { chunks, csize, usize, crc, added }.
   */
  async function patchExecutable(file, entry, onProgress) {
    var reader = (await openEntry(file, entry)).getReader();
    var packer = new CompressionStream("deflate-raw");
    var writer = packer.writable.getWriter();
    var chunks = [];
    var csize = 0;
    var collecting = (async function () {
      var r = packer.readable.getReader();
      for (;;) {
        var c = await r.read();
        if (c.done) break;
        chunks.push(c.value);
        csize += c.value.length;
      }
    })();

    var total = entry.usize;
    var pending = [];
    var have = 0;
    var need = HEADER_64; // grows once the size of the load commands is known
    var result = null;
    var written = 0;
    var crc = 0xffffffff;
    var seen = 0;

    var emit = async function (bytes) {
      // Never past `keep`: that is where the old signature began.
      var room = result.keep - written;
      if (room <= 0) return;
      var part = bytes.length > room ? bytes.subarray(0, room) : bytes;
      crc = crcUpdate(crc, part);
      written += part.length;
      await writer.write(part);
    };

    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      seen += r.value.length;
      if (result) {
        await emit(r.value);
      } else {
        pending.push(r.value);
        have += r.value.length;
        if (have >= HEADER_64 && need === HEADER_64) {
          var start = concat(pending, have);
          pending = [start];
          var sv = view(start);
          if (sv.getUint32(0, true) !== MH_MAGIC_64) {
            var be = sv.getUint32(0, false);
            if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
              throw PatchError("this app's main file holds more than one architecture, which this page can't patch. Use the patch script instead.");
            }
            throw PatchError("the main executable is not a 64-bit Mach-O file");
          }
          need = Math.min(total, HEADER_64 + sv.getUint32(20, true) + 4096);
        }
        if (need !== HEADER_64 && have >= need) {
          var head = concat(pending, have);
          pending = [];
          result = patchHeader(head, total);
          await emit(head);
        }
      }
      if (onProgress) onProgress(seen / total);
    }
    if (!result) {
      if (!have) throw PatchError("the main executable is empty");
      var rest = concat(pending, have);
      result = patchHeader(rest, total);
      await emit(rest);
    }
    if (seen !== total) throw PatchError("the main executable didn't unpack to the size the IPA says it should");
    await writer.close();
    await collecting;
    return { chunks: chunks, csize: csize, usize: written, crc: (crc ^ 0xffffffff) >>> 0, added: result.added };
  }

  // ------------------------------------------------------------ property lists

  function Real(value) {
    this.value = value;
  }
  function Uid(value) {
    this.value = value;
  }

  function parseBinaryPlist(b) {
    var dv = view(b);
    if (b.length < 40) throw PatchError("Info.plist is damaged");
    var t = b.length - 32;
    var offsetSize = b[t + 6];
    var refSize = b[t + 7];
    var numObjects = u64be(t + 8);
    var top = u64be(t + 16);
    var tableOffset = u64be(t + 24);
    function u64be(at) {
      return dv.getUint32(at, false) * 4294967296 + dv.getUint32(at + 4, false);
    }
    function uint(at, size) {
      var v = 0;
      for (var i = 0; i < size; i++) v = v * 256 + b[at + i];
      return v;
    }
    if (!offsetSize || !refSize || tableOffset + numObjects * offsetSize > t) throw PatchError("Info.plist is damaged");
    var depth = 0;
    function object(index) {
      if (index >= numObjects) throw PatchError("Info.plist is damaged");
      if (++depth > 64) throw PatchError("Info.plist is nested too deeply");
      var at = uint(tableOffset + index * offsetSize, offsetSize);
      var marker = b[at];
      var type = marker >> 4;
      var info = marker & 15;
      var p = at + 1;
      var length = info;
      var result;
      function count() {
        if (info !== 15) return;
        var size = 1 << (b[p] & 15);
        length = uint(p + 1, size);
        p += 1 + size;
      }
      if (type === 0) {
        result = info === 9 ? true : info === 8 ? false : null;
      } else if (type === 1) {
        var size = 1 << info;
        if (size === 8) {
          var hi = dv.getInt32(p, false);
          result = hi * 4294967296 + dv.getUint32(p + 4, false);
        } else result = uint(p, size);
      } else if (type === 2) {
        result = new Real(info === 2 ? dv.getFloat32(p, false) : dv.getFloat64(p, false));
      } else if (type === 3) {
        result = new Date(Date.UTC(2001, 0, 1) + dv.getFloat64(p, false) * 1000);
      } else if (type === 4) {
        count();
        result = b.slice(p, p + length);
      } else if (type === 5) {
        count();
        result = "";
        for (var i = 0; i < length; i++) result += String.fromCharCode(b[p + i]);
      } else if (type === 6) {
        count();
        result = "";
        for (var j = 0; j < length; j++) result += String.fromCharCode(dv.getUint16(p + j * 2, false));
      } else if (type === 8) {
        result = new Uid(uint(p, info + 1));
      } else if (type === 10) {
        count();
        result = [];
        for (var k = 0; k < length; k++) result.push(object(uint(p + k * refSize, refSize)));
      } else if (type === 13) {
        count();
        result = {};
        for (var m = 0; m < length; m++) {
          var key = object(uint(p + m * refSize, refSize));
          if (typeof key !== "string") throw PatchError("Info.plist is damaged");
          // Own property even for odd keys like "__proto__".
          Object.defineProperty(result, key, {
            value: object(uint(p + (length + m) * refSize, refSize)),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      } else {
        throw PatchError("Info.plist holds a kind of value this page doesn't know");
      }
      depth--;
      return result;
    }
    return object(top);
  }

  function unescapeXml(s) {
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, function (_, e) {
      if (e === "lt") return "<";
      if (e === "gt") return ">";
      if (e === "amp") return "&";
      if (e === "quot") return '"';
      if (e === "apos") return "'";
      return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    });
  }
  function escapeXml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function parseXmlPlist(text) {
    var body = text.replace(/<\?[\s\S]*?\?>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<!DOCTYPE[^>]*>/i, "");
    var re = /<(\/?)([A-Za-z0-9]+)[^>]*?(\/?)>|([^<]+)/g;
    var tokens = [];
    var m;
    while ((m = re.exec(body))) {
      if (m[4] !== undefined) tokens.push({ text: m[4] });
      else tokens.push({ tag: m[2], close: !!m[1], empty: !!m[3] });
    }
    var i = 0;
    var depth = 0;
    function skipSpace() {
      while (i < tokens.length && tokens[i].text !== undefined && !tokens[i].text.trim()) i++;
    }
    function textOf(tag) {
      var s = "";
      while (i < tokens.length && tokens[i].text !== undefined) s += tokens[i++].text;
      if (!tokens[i] || !tokens[i].close || tokens[i].tag !== tag) throw PatchError("Info.plist is damaged");
      i++;
      return unescapeXml(s);
    }
    function value() {
      skipSpace();
      var t = tokens[i++];
      if (!t || t.tag === undefined || t.close) throw PatchError("Info.plist is damaged");
      if (++depth > 64) throw PatchError("Info.plist is nested too deeply");
      var out;
      if (t.tag === "true") out = true;
      else if (t.tag === "false") out = false;
      else if (t.tag === "dict") {
        out = {};
        if (!t.empty) {
          for (;;) {
            skipSpace();
            var k = tokens[i];
            if (k && k.close && k.tag === "dict") { i++; break; }
            if (!k || k.tag !== "key" || k.close) throw PatchError("Info.plist is damaged");
            i++;
            var key = k.empty ? "" : textOf("key");
            Object.defineProperty(out, key, { value: value(), enumerable: true, writable: true, configurable: true });
          }
        }
      } else if (t.tag === "array") {
        out = [];
        if (!t.empty) {
          for (;;) {
            skipSpace();
            var a = tokens[i];
            if (a && a.close && a.tag === "array") { i++; break; }
            out.push(value());
          }
        }
      } else {
        var s = t.empty ? "" : textOf(t.tag);
        if (t.tag === "string") out = s;
        else if (t.tag === "integer") out = parseInt(s.trim(), s.trim().indexOf("0x") === 0 ? 16 : 10);
        else if (t.tag === "real") out = new Real(parseFloat(s));
        else if (t.tag === "date") out = new Date(s.trim());
        else if (t.tag === "data") {
          var bin = atob(s.replace(/\s+/g, ""));
          out = new Uint8Array(bin.length);
          for (var n = 0; n < bin.length; n++) out[n] = bin.charCodeAt(n);
        } else throw PatchError("Info.plist holds a kind of value this page doesn't know");
      }
      depth--;
      return out;
    }
    skipSpace();
    var first = tokens[i];
    if (!first || first.tag !== "plist") throw PatchError("Info.plist is damaged");
    i++;
    return value();
  }

  function parsePlist(bytes) {
    if (bytes.length >= 8 && fromUtf8.decode(bytes.subarray(0, 6)) === "bplist") return parseBinaryPlist(bytes);
    return parseXmlPlist(fromUtf8.decode(bytes));
  }

  /** Writes a property list as XML, which iOS reads as happily as the binary kind. */
  function writePlist(top) {
    var out = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
    ];
    function put(v, indent) {
      if (v === true) out.push(indent + "<true/>");
      else if (v === false) out.push(indent + "<false/>");
      else if (typeof v === "string") out.push(indent + "<string>" + escapeXml(v) + "</string>");
      else if (typeof v === "number") out.push(indent + "<integer>" + String(Math.trunc(v)) + "</integer>");
      else if (v instanceof Real) out.push(indent + "<real>" + String(v.value) + "</real>");
      else if (v instanceof Date) out.push(indent + "<date>" + v.toISOString().replace(/\.\d+Z$/, "Z") + "</date>");
      else if (v instanceof Uint8Array) {
        var s = "";
        for (var i = 0; i < v.length; i++) s += String.fromCharCode(v[i]);
        out.push(indent + "<data>" + btoa(s) + "</data>");
      } else if (Array.isArray(v)) {
        if (!v.length) return out.push(indent + "<array/>");
        out.push(indent + "<array>");
        v.forEach(function (x) { put(x, indent + "\t"); });
        out.push(indent + "</array>");
      } else if (v && typeof v === "object" && !(v instanceof Uid)) {
        var keys = Object.keys(v);
        if (!keys.length) return out.push(indent + "<dict/>");
        out.push(indent + "<dict>");
        keys.forEach(function (k) {
          out.push(indent + "\t<key>" + escapeXml(k) + "</key>");
          put(v[k], indent + "\t");
        });
        out.push(indent + "</dict>");
      } else {
        throw PatchError("Info.plist holds a value that can't be written back");
      }
    }
    put(top, "");
    out.push("</plist>", "");
    return utf8.encode(out.join("\n"));
  }

  function editInfoPlist(plist) {
    plist.UIFileSharingEnabled = true;
    plist.LSSupportsOpeningDocumentsInPlace = true;
    var ats = plist.NSAppTransportSecurity;
    if (!ats || typeof ats !== "object" || Array.isArray(ats)) ats = {};
    ats.NSAllowsLocalNetworking = true;
    plist.NSAppTransportSecurity = ats;
    if (!plist.NSLocalNetworkUsageDescription) plist.NSLocalNetworkUsageDescription = LOCAL_NETWORK_REASON;
    return plist;
  }

  // ------------------------------------------------------------ writing the zip

  var DOS_TIME = 0;
  var DOS_DATE = ((2020 - 1980) << 9) | (1 << 5) | 1;

  function localHeader(nameBytes, method, crc, csize, usize) {
    var h = new Uint8Array(30 + nameBytes.length);
    var dv = view(h);
    dv.setUint32(0, SIG_LOCAL, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0x0800, true); // names are UTF-8
    dv.setUint16(8, method, true);
    dv.setUint16(10, DOS_TIME, true);
    dv.setUint16(12, DOS_DATE, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, csize, true);
    dv.setUint32(22, usize, true);
    dv.setUint16(26, nameBytes.length, true);
    h.set(nameBytes, 30);
    return h;
  }

  function centralRecord(nameBytes, method, crc, csize, usize, mode, offset) {
    var h = new Uint8Array(46 + nameBytes.length);
    var dv = view(h);
    dv.setUint32(0, SIG_CENTRAL, true);
    dv.setUint16(4, (3 << 8) | 20, true); // made on unix, so modes survive
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0x0800, true);
    dv.setUint16(10, method, true);
    dv.setUint16(12, DOS_TIME, true);
    dv.setUint16(14, DOS_DATE, true);
    dv.setUint32(16, crc, true);
    dv.setUint32(20, csize, true);
    dv.setUint32(24, usize, true);
    dv.setUint16(28, nameBytes.length, true);
    dv.setUint32(38, ((mode << 16) | (mode & 0x4000 ? 0x10 : 0)) >>> 0, true);
    dv.setUint32(42, offset, true);
    h.set(nameBytes, 46);
    return h;
  }

  // ------------------------------------------------------------ the patch

  var S_IFMT = 0xf000;
  var S_IFLNK = 0xa000;
  var S_IFDIR = 0x4000;
  var S_IFREG = 0x8000;

  /**
   * Patches `file` (a Blob of the IPA) with `dylib` (a Uint8Array).
   * options: { stripExtensions, log(message), progress(fraction) }
   * Returns { blob, bundleId, version, removed: [...], added }.
   */
  async function patch(file, dylib, options) {
    options = options || {};
    var log = options.log || function () {};
    if (typeof CompressionStream === "undefined" || typeof DecompressionStream === "undefined") {
      throw PatchError("This browser is too old for this page. Update it, or use the patch script instead.");
    }
    checkDylib(dylib);

    log("Reading the IPA");
    var zip = await readZip(file);
    var entries = zip.entries;
    entries.forEach(function (e) {
      if (e.name.charAt(0) === "/" || e.name.split("/").indexOf("..") !== -1 || e.name.indexOf("\\") !== -1) {
        throw PatchError("This IPA contains an unsafe path: " + e.name);
      }
    });

    var apps = {};
    entries.forEach(function (e) {
      var m = /^Payload\/([^/]+\.app)\//.exec(e.name);
      if (m) apps[m[1]] = true;
    });
    var appNames = Object.keys(apps);
    if (!entries.some(function (e) { return e.name.indexOf("Payload/") === 0; })) throw PatchError("This isn't an app: the IPA has no Payload folder");
    if (appNames.length !== 1) throw PatchError("Expected one app in the IPA, found " + appNames.length);
    var app = "Payload/" + appNames[0] + "/";
    var byName = {};
    entries.forEach(function (e) { byName[e.name] = e; });

    var infoEntry = byName[app + "Info.plist"];
    if (!infoEntry) throw PatchError("The app has no Info.plist");
    var plist = parsePlist(await readAll(file, infoEntry));
    if (!plist || typeof plist !== "object" || Array.isArray(plist)) throw PatchError("Info.plist is damaged");
    var executable = plist.CFBundleExecutable;
    var mainEntry = typeof executable === "string" && executable.indexOf("/") === -1 ? byName[app + executable] : null;
    if (!mainEntry || (mainEntry.mode & S_IFMT) === S_IFLNK) throw PatchError("Info.plist doesn't name the app's main file");
    var bundleId = typeof plist.CFBundleIdentifier === "string" ? plist.CFBundleIdentifier : "?";
    var version = typeof plist.CFBundleShortVersionString === "string" ? plist.CFBundleShortVersionString : "?";
    log(bundleId + " " + version);
    if (bundleId !== DISCORD_BUNDLE_ID) log("Note: this doesn't look like Discord (" + bundleId + "); continuing anyway");

    // What goes, and why.
    var removed = [];
    var dropped = function (e) {
      if (e.name.indexOf("Payload/") !== 0) return "outside the app";
      if (e.name.indexOf(app) !== 0) return null;
      var rel = e.name.slice(app.length);
      var parts = rel.split("/");
      if (options.stripExtensions && /^(PlugIns|Extensions|Watch)$/.test(parts[0]) && parts.length > 1) return "app extension";
      if (parts.indexOf("_CodeSignature") !== -1 || parts.indexOf("SC_Info") !== -1) return "old signature";
      if (parts[parts.length - 1] === "embedded.mobileprovision") return "old signature";
      return null;
    };
    var replaced = {};
    replaced[app + "Info.plist"] = true;
    replaced[mainEntry.name] = true;
    replaced[app + "Frameworks/" + DYLIB_NAME] = true;

    var kept = [];
    entries.forEach(function (e) {
      var why = dropped(e);
      if (why) {
        if (e.name.slice(-1) !== "/") removed.push(e.name);
        return;
      }
      if (!replaced[e.name]) kept.push(e);
    });
    if (options.stripExtensions) log("Removed app extensions");

    log("Checking that the app is decrypted");
    var encrypted = [];
    var candidates = kept.concat([mainEntry]).filter(function (e) {
      if (e.name.slice(-1) === "/" || (e.mode & S_IFMT) === S_IFLNK || e.usize < 4096) return false;
      var base = e.name.slice(e.name.lastIndexOf("/") + 1);
      return base.indexOf(".") === -1 || /\.dylib$/.test(base);
    });
    for (var c = 0; c < candidates.length; c++) {
      var start = await readStart(file, candidates[c], 96 * 1024);
      var offs = sliceOffsets(start);
      if (!offs) continue;
      var far = Math.max.apply(null, offs);
      if (far + HEADER_64 > start.length && far < 16 * 1024 * 1024) start = await readStart(file, candidates[c], far + 96 * 1024);
      if (offs.some(function (o) { return cryptidOf(start, o); })) encrypted.push(candidates[c].name.slice(app.length));
    }
    if (encrypted.length) {
      throw PatchError(
        "This IPA is still encrypted (" + encrypted.slice(0, 5).join(", ") + "). Pillar only works on a decrypted IPA that you dumped from your own device.",
      );
    }

    log("Adding Pillar to the app");
    var main;
    try {
      main = await patchExecutable(file, mainEntry, options.progress);
    } catch (e) {
      if (e && e.message === "ENCRYPTED") {
        throw PatchError("This IPA is still encrypted (" + executable + "). Pillar only works on a decrypted IPA that you dumped from your own device.");
      }
      throw e;
    }
    log(main.added ? "Added Pillar's entry to the app" : "Pillar's entry was already there (this IPA was patched before)");

    var plistBytes = writePlist(editInfoPlist(plist));
    var plistPacked = await deflate(plistBytes);
    var dylibPacked = await deflate(dylib);

    log("Putting the IPA back together");
    // Where each original entry's bytes end: at the next entry, or at the directory.
    var starts = entries.map(function (e) { return e.offset; }).sort(function (a, b) { return a - b; });
    var endOf = {};
    starts.forEach(function (s, i) { endOf[s] = i + 1 < starts.length ? starts[i + 1] : zip.directoryOffset; });

    var parts = [];
    var directory = [];
    var offset = 0;
    var names = {};
    kept.forEach(function (e) {
      var length = endOf[e.offset] - e.offset;
      parts.push(file.slice(e.offset, e.offset + length));
      var record = e.record.slice();
      view(record).setUint32(42, offset, true);
      directory.push(record);
      names[e.name] = true;
      offset += length;
    });
    var add = function (name, method, packed, crc, csize, usize, mode) {
      var nameBytes = utf8.encode(name);
      var header = localHeader(nameBytes, method, crc, csize, usize);
      parts.push(header);
      (Array.isArray(packed) ? packed : [packed]).forEach(function (p) { parts.push(p); });
      directory.push(centralRecord(nameBytes, method, crc, csize, usize, mode, offset));
      offset += header.length + csize;
    };
    if (!names[app + "Frameworks/"]) add(app + "Frameworks/", 0, new Uint8Array(0), 0, 0, 0, S_IFDIR | 0x1ed);
    add(app + "Frameworks/" + DYLIB_NAME, 8, dylibPacked, crc32(dylib), dylibPacked.length, dylib.length, S_IFREG | 0x1ed);
    add(mainEntry.name, 8, main.chunks, main.crc, main.csize, main.usize, (mainEntry.mode & 0x1ff ? mainEntry.mode : S_IFREG | 0x1ed) | 0x49);
    add(infoEntry.name, 8, plistPacked, crc32(plistBytes), plistPacked.length, plistBytes.length, infoEntry.mode & 0x1ff ? infoEntry.mode : S_IFREG | 0x1a4);

    if (offset >= 0xfff00000) throw PatchError("The patched IPA would be over 4 GB");
    var dirSize = 0;
    directory.forEach(function (r) {
      parts.push(r);
      dirSize += r.length;
    });
    var count = directory.length;
    if (count >= 0xffff) {
      var e64 = new Uint8Array(56 + 20);
      var ev = view(e64);
      ev.setUint32(0, SIG_END64, true);
      setU64(ev, 4, 44);
      ev.setUint16(12, (3 << 8) | 45, true);
      ev.setUint16(14, 45, true);
      setU64(ev, 24, count);
      setU64(ev, 32, count);
      setU64(ev, 40, dirSize);
      setU64(ev, 48, offset);
      ev.setUint32(56, SIG_END64_LOCATOR, true);
      setU64(ev, 64, offset + dirSize);
      ev.setUint32(72, 1, true);
      parts.push(e64);
    }
    var endRecord = new Uint8Array(22);
    var endView = view(endRecord);
    endView.setUint32(0, SIG_END, true);
    endView.setUint16(8, Math.min(count, 0xffff), true);
    endView.setUint16(10, Math.min(count, 0xffff), true);
    endView.setUint32(12, dirSize, true);
    endView.setUint32(16, offset, true);
    parts.push(endRecord);

    return {
      blob: new Blob(parts, { type: "application/octet-stream" }),
      bundleId: bundleId,
      version: version,
      removed: removed,
      added: main.added,
    };
  }

  root.PrismPatcher = { patch: patch, parsePlist: parsePlist, writePlist: writePlist, PatchError: PatchError, LOAD_PATH: LOAD_PATH };
})(typeof window !== "undefined" ? window : globalThis);
