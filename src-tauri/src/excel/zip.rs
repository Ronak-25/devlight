//! The little of the ZIP format a workbook needs: the list of its parts, and one part as a stream.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};

use flate2::read::DeflateDecoder;

use super::damaged;
use crate::error::{AppError, AppResult};

struct Part {
    method: u16,
    locked: bool,
    packed: u64,
    offset: u64,
}

pub struct Zip {
    file: File,
    parts: HashMap<String, Part>,
}

/// Names are compared without their case, as Excel does.
fn key(name: &str) -> String {
    name.trim_start_matches('/').to_ascii_lowercase()
}

fn u16_at(b: &[u8], at: usize) -> AppResult<u16> {
    b.get(at..at + 2).map(|s| u16::from_le_bytes([s[0], s[1]])).ok_or_else(damaged)
}

fn u32_at(b: &[u8], at: usize) -> AppResult<u32> {
    b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]])).ok_or_else(damaged)
}

fn u64_at(b: &[u8], at: usize) -> AppResult<u64> {
    Ok(u64::from(u32_at(b, at)?) | (u64::from(u32_at(b, at + 4)?) << 32))
}

impl Zip {
    pub fn open(mut file: File) -> AppResult<Self> {
        // The list of parts is at the end, before a comment of at most 64 KB.
        let len = file.metadata()?.len();
        let tail_at = len.saturating_sub(66_000);
        file.seek(SeekFrom::Start(tail_at))?;
        let mut tail = Vec::new();
        (&file).take(66_000).read_to_end(&mut tail)?;
        let end = tail.windows(4).rposition(|w| w == b"PK\x05\x06").ok_or_else(damaged)?;
        let size = u64::from(u32_at(&tail, end + 12)?);
        let start = u64::from(u32_at(&tail, end + 16)?);
        if start + size > len {
            return Err(damaged());
        }
        file.seek(SeekFrom::Start(start))?;
        let mut list = Vec::new();
        (&file).take(size).read_to_end(&mut list)?;

        let mut parts = HashMap::new();
        let mut at = 0;
        while list.get(at..at + 4) == Some(b"PK\x01\x02") {
            let name_len = usize::from(u16_at(&list, at + 28)?);
            let extra_len = usize::from(u16_at(&list, at + 30)?);
            let note_len = usize::from(u16_at(&list, at + 32)?);
            let name = list.get(at + 46..at + 46 + name_len).ok_or_else(damaged)?;
            let extra = list.get(at + 46 + name_len..at + 46 + name_len + extra_len).ok_or_else(damaged)?;
            let mut packed = u64::from(u32_at(&list, at + 20)?);
            let mut offset = u64::from(u32_at(&list, at + 42)?);
            let full = u32_at(&list, at + 24)?;
            // Some programs always write the 64-bit sizes, which are in the extra field.
            let mut e = 0;
            while e + 4 <= extra.len() {
                let field = usize::from(u16_at(extra, e + 2)?);
                if u16_at(extra, e)? == 1 {
                    let mut p = e + 4 + if full == u32::MAX { 8 } else { 0 };
                    if packed == u64::from(u32::MAX) {
                        packed = u64_at(extra, p)?;
                        p += 8;
                    }
                    if offset == u64::from(u32::MAX) {
                        offset = u64_at(extra, p)?;
                    }
                }
                e += 4 + field;
            }
            parts.insert(
                key(&String::from_utf8_lossy(name)),
                Part { method: u16_at(&list, at + 10)?, locked: u16_at(&list, at + 8)? & 1 == 1, packed, offset },
            );
            at += 46 + name_len + extra_len + note_len;
        }
        Ok(Self { file, parts })
    }

    pub fn has(&self, name: &str) -> bool {
        self.parts.contains_key(&key(name))
    }

    /// One part, unpacked while it is read. `None`: there is no such part. Takes `&mut`, as parts
    /// share the file's position: only one can be read at a time.
    pub fn read(&mut self, name: &str) -> AppResult<Option<Box<dyn BufRead + '_>>> {
        let Some(part) = self.parts.get(&key(name)) else { return Ok(None) };
        if part.locked {
            return Err(AppError::Unsupported("This workbook is protected with a password.".into()));
        }
        let file = &mut self.file;
        file.seek(SeekFrom::Start(part.offset))?;
        let mut head = [0; 30];
        file.read_exact(&mut head)?;
        if !head.starts_with(b"PK\x03\x04") {
            return Err(damaged());
        }
        let skip = i64::from(u16_at(&head, 26)?) + i64::from(u16_at(&head, 28)?);
        file.seek(SeekFrom::Current(skip))?;
        let packed = file.take(part.packed);
        Ok(Some(match part.method {
            0 => Box::new(BufReader::new(packed)),
            8 => Box::new(BufReader::with_capacity(32 * 1024, DeflateDecoder::new(packed))),
            _ => return Err(damaged()),
        }))
    }
}
