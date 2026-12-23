use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

pub const FRAME_DATA: u8 = 0x01;
pub const FRAME_EXIT: u8 = 0x02;

/// Default micro-batching window (within 5-16 ms target).
pub const DEFAULT_BATCH_WINDOW_MS: u64 = 12;
/// Maximum raw payload bytes flushed in a single frame.
pub const DEFAULT_BATCH_MAX_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BatchConfig {
    pub window: Duration,
    pub max_bytes: usize,
}

impl Default for BatchConfig {
    fn default() -> Self {
        Self {
            window: Duration::from_millis(DEFAULT_BATCH_WINDOW_MS),
            max_bytes: DEFAULT_BATCH_MAX_BYTES,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtyExitEvent {
    pub exit_code: Option<u32>,
    pub signal: Option<String>,
}

/// Encodes an exit event as a tagged binary frame (`0x02` + UTF-8 JSON).
pub fn encode_exit_frame(event: &PtyExitEvent) -> Vec<u8> {
    let payload = serde_json::to_vec(event)
        .unwrap_or_else(|_| br#"{"exitCode":null,"signal":null}"#.to_vec());
    let mut frame = Vec::with_capacity(1 + payload.len());
    frame.push(FRAME_EXIT);
    frame.extend_from_slice(&payload);
    frame
}

fn push_chunk_and_flush_full(
    pending: &mut Vec<u8>,
    deadline: &mut Option<Instant>,
    chunk: &[u8],
    config: BatchConfig,
    send_frame: &mut impl FnMut(Vec<u8>) -> bool,
) -> bool {
    let max_bytes = config.max_bytes.max(1);
    let mut offset = 0;

    while offset < chunk.len() {
        if pending.is_empty() {
            pending.push(FRAME_DATA);
            *deadline = Some(Instant::now() + config.window);
        }

        let buffered_payload = pending.len().saturating_sub(1);
        let available = max_bytes.saturating_sub(buffered_payload);
        let take = available.min(chunk.len() - offset);

        pending.extend_from_slice(&chunk[offset..offset + take]);
        offset += take;

        if pending.len() - 1 >= max_bytes {
            let frame = std::mem::take(pending);
            *deadline = None;
            if !send_frame(frame) {
                return false;
            }
        }
    }

    true
}

fn flush_pending(
    pending: &mut Vec<u8>,
    deadline: &mut Option<Instant>,
    send_frame: &mut impl FnMut(Vec<u8>) -> bool,
) -> bool {
    *deadline = None;
    if pending.len() <= 1 {
        pending.clear();
        return true;
    }

    let frame = std::mem::take(pending);
    send_frame(frame)
}

/// Coalesces raw PTY output bytes into micro-batched binary frames (`0x01` + raw bytes).
///
/// Raw bytes are never decoded as UTF-8, so split multibyte UTF-8 characters and ANSI escape
/// sequences across read boundaries are preserved byte-for-byte. Stops cleanly without panicking
/// if `send_frame` returns `false` (e.g. when the UI channel has closed).
pub fn run_batcher_loop(
    rx: Receiver<Vec<u8>>,
    config: BatchConfig,
    mut send_frame: impl FnMut(Vec<u8>) -> bool,
) {
    let mut pending: Vec<u8> = Vec::new();
    let mut deadline: Option<Instant> = None;

    loop {
        if pending.is_empty() {
            match rx.recv() {
                Ok(chunk) => {
                    if chunk.is_empty() {
                        continue;
                    }
                    if !push_chunk_and_flush_full(
                        &mut pending,
                        &mut deadline,
                        &chunk,
                        config,
                        &mut send_frame,
                    ) {
                        return;
                    }
                }
                Err(_) => return,
            }
        } else {
            let remaining = deadline
                .map(|d| d.saturating_duration_since(Instant::now()))
                .unwrap_or(Duration::ZERO);

            if remaining.is_zero() {
                if !flush_pending(&mut pending, &mut deadline, &mut send_frame) {
                    return;
                }
                continue;
            }

            match rx.recv_timeout(remaining) {
                Ok(chunk) => {
                    if chunk.is_empty() {
                        continue;
                    }
                    if !push_chunk_and_flush_full(
                        &mut pending,
                        &mut deadline,
                        &chunk,
                        config,
                        &mut send_frame,
                    ) {
                        return;
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    if !flush_pending(&mut pending, &mut deadline, &mut send_frame) {
                        return;
                    }
                }
                Err(RecvTimeoutError::Disconnected) => {
                    let _ = flush_pending(&mut pending, &mut deadline, &mut send_frame);
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;

    #[test]
    fn coalesces_small_chunks_and_flushes_on_disconnect() {
        let (tx, rx) = mpsc::channel();
        tx.send(b"hel".to_vec()).expect("send 1");
        tx.send(b"lo ".to_vec()).expect("send 2");
        tx.send(b"world".to_vec()).expect("send 3");
        drop(tx);

        let mut frames = Vec::new();
        run_batcher_loop(
            rx,
            BatchConfig {
                window: Duration::from_millis(50),
                max_bytes: 1024,
            },
            |frame| {
                frames.push(frame);
                true
            },
        );

        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0][0], FRAME_DATA);
        assert_eq!(&frames[0][1..], b"hello world");
    }

    #[test]
    fn flushes_immediately_when_max_bytes_reached_and_splits_oversized_chunk() {
        let (tx, rx) = mpsc::channel();
        tx.send(b"abcdefg".to_vec()).expect("send oversized");
        drop(tx);

        let mut frames = Vec::new();
        run_batcher_loop(
            rx,
            BatchConfig {
                window: Duration::from_secs(5),
                max_bytes: 3,
            },
            |frame| {
                frames.push(frame);
                true
            },
        );

        let payloads: Vec<&[u8]> = frames.iter().map(|f| &f[1..]).collect();
        assert_eq!(payloads, vec![b"abc".as_slice(), b"def".as_slice(), b"g".as_slice()]);
        assert!(frames.iter().all(|f| f[0] == FRAME_DATA));
    }

    #[test]
    fn preserves_split_utf8_multibyte_and_ansi_escape_sequences() {
        // "café 🚀" + ANSI "\x1b[32mOK\x1b[0m" split right inside multibyte char and CSI sequence.
        let original = b"caf\xc3\xa9 \xf0\x9f\x9a\x80 \x1b[32mOK\x1b[0m";
        let (tx, rx) = mpsc::channel();
        tx.send(original[..4].to_vec()).expect("chunk 1"); // ends on 0xC3
        tx.send(original[4..9].to_vec()).expect("chunk 2"); // starts on 0xA9, splits rocket
        tx.send(original[9..13].to_vec()).expect("chunk 3"); // ends mid-ANSI
        tx.send(original[13..].to_vec()).expect("chunk 4");
        drop(tx);

        let mut reassembled = Vec::new();
        run_batcher_loop(
            rx,
            BatchConfig {
                window: Duration::from_millis(10),
                max_bytes: 6,
            },
            |frame| {
                assert_eq!(frame[0], FRAME_DATA);
                reassembled.extend_from_slice(&frame[1..]);
                true
            },
        );

        assert_eq!(reassembled, original);
        assert_eq!(
            std::str::from_utf8(&reassembled).expect("valid utf8 after reassembly"),
            "café 🚀 \x1b[32mOK\x1b[0m"
        );
    }

    #[test]
    fn stops_gracefully_when_sink_reports_closed() {
        let (tx, rx) = mpsc::channel();
        tx.send(b"1234".to_vec()).expect("chunk 1");
        tx.send(b"5678".to_vec()).expect("chunk 2");
        drop(tx);

        let mut calls = 0;
        run_batcher_loop(
            rx,
            BatchConfig {
                window: Duration::from_millis(20),
                max_bytes: 4,
            },
            |_frame| {
                calls += 1;
                false
            },
        );

        assert_eq!(calls, 1);
    }

    #[test]
    fn encodes_exit_frame_with_tag_and_camel_case_json() {
        let frame = encode_exit_frame(&PtyExitEvent {
            exit_code: Some(0),
            signal: None,
        });
        assert_eq!(frame[0], FRAME_EXIT);
        let parsed: serde_json::Value = serde_json::from_slice(&frame[1..]).expect("parse json");
        assert_eq!(parsed["exitCode"], 0);
        assert!(parsed["signal"].is_null());
    }
}
