use super::{
    documents::DocumentLease,
    files::{canonical_identity, FileService},
    grants::opened_file_path,
    identity::{identify, FileIdentity},
    snapshot::finish_metadata,
};
use crate::models::{
    io_error, AppError, ErrorCode, FileMetadata, FileRef, OpenDocument, OpenDocumentContent,
    TextFormat,
};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
};

const PROBE_BYTES: usize = 8 * 1024;

const BINARY_SIGNATURES: &[&[u8]] = &[
    b"%PDF-",
    b"PK\x03\x04",
    b"PK\x05\x06",
    b"PK\x07\x08",
    b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1",
    b"\x7FELF",
    b"\xCA\xFE\xBA\xBE",
    b"Rar!\x1A\x07",
    b"7z\xBC\xAF\x27\x1C",
    b"\x1F\x8B",
    b"BZh",
    b"\xFD7zXZ\x00",
    b"SQLite format 3\x00",
    b"\x00asm",
    b"OggS",
    b"fLaC",
    b"ID3",
    b"RIFF",
    b"\x00\x00\x01\x00",
    b"II*\x00",
    b"MM\x00*",
    b"%!PS-Adobe-",
];

pub(super) struct UnsupportedProbe {
    pub file: File,
    pub path: PathBuf,
    pub identity: FileIdentity,
    pub metadata: FileMetadata,
}

impl FileService {
    pub(super) fn open_unsupported(
        &mut self,
        reference: FileRef,
        file: File,
        preferred_document_id: Option<&str>,
    ) -> Result<OpenDocument, AppError> {
        let probe = read_unsupported_probe(file)?;
        self.open_unsupported_probe(reference, probe, preferred_document_id)
    }

    pub(super) fn open_unsupported_snapshot(
        &mut self,
        reference: FileRef,
        snapshot: super::snapshot::DiskSnapshot,
        preferred_document_id: Option<&str>,
    ) -> Result<OpenDocument, AppError> {
        self.open_unsupported(reference, snapshot.file, preferred_document_id)
    }

    fn open_unsupported_probe(
        &mut self,
        reference: FileRef,
        probe: UnsupportedProbe,
        preferred_document_id: Option<&str>,
    ) -> Result<OpenDocument, AppError> {
        let canonical_identity = canonical_identity(&probe.identity);
        let document_id = self.documents.register_preferred(
            DocumentLease {
                identity: probe.identity,
                reference: reference.clone(),
                path: probe.path,
                file: probe.file,
            },
            preferred_document_id,
        )?;
        self.documents.mark_unsupported(&document_id);
        Ok(OpenDocument {
            document_id,
            canonical_identity,
            write_owner_window_id: None,
            writable: true,
            reference,
            metadata: probe.metadata,
            format: TextFormat {
                encoding: "binary".into(),
                bom: "none".into(),
                line_ending: "lf".into(),
            },
            warnings: vec![],
            mode: "unsupported-readonly",
            content: OpenDocumentContent::Unsupported,
        })
    }
}

pub(super) fn unsupported_metadata(file: File) -> Result<FileMetadata, AppError> {
    read_unsupported_probe(file).map(|probe| probe.metadata)
}

pub(super) fn peek_unsupported(file: &mut File) -> Result<bool, AppError> {
    let header = read_header(file)?;
    Ok(looks_unsupported(&header))
}

pub(super) fn looks_unsupported(header: &[u8]) -> bool {
    if header.is_empty() || header.starts_with(&[0xff, 0xfe]) || header.starts_with(&[0xfe, 0xff]) {
        return false;
    }
    if BINARY_SIGNATURES
        .iter()
        .any(|signature| header.starts_with(signature))
        || (header.len() >= 12 && &header[4..8] == b"ftyp")
        || header[..header.len().min(1024)]
            .windows(5)
            .any(|window| window == b"%PDF-")
    {
        return true;
    }
    if header.iter().any(|byte| *byte == 0) || controls_exceed_text_budget(header) {
        return !probably_utf16_without_bom(header);
    }
    false
}

fn controls_exceed_text_budget(header: &[u8]) -> bool {
    let controls = header
        .iter()
        .filter(|byte| {
            (**byte < 0x20 && !matches!(**byte, b'\t' | b'\n' | b'\r')) || **byte == 0x7f
        })
        .count();
    controls > header.len() / 100
}

pub(super) fn probably_utf16_without_bom(header: &[u8]) -> bool {
    let pairs: Vec<&[u8]> = header.chunks_exact(2).take(4096).collect();
    if pairs.is_empty() {
        return false;
    }
    let mut little_endian = 0usize;
    let mut big_endian = 0usize;
    for pair in &pairs {
        if pair[1] == 0 && text_byte(pair[0]) {
            little_endian += 1;
        }
        if pair[0] == 0 && text_byte(pair[1]) {
            big_endian += 1;
        }
    }
    little_endian * 10 >= pairs.len() * 8 || big_endian * 10 >= pairs.len() * 8
}

fn text_byte(byte: u8) -> bool {
    byte >= 0x20 || matches!(byte, b'\t' | b'\n' | b'\r')
}

fn read_unsupported_probe(mut file: File) -> Result<UnsupportedProbe, AppError> {
    file.seek(SeekFrom::Start(0)).map_err(io_error)?;
    let path = opened_file_path(&file)?;
    let before = file.metadata().map_err(io_error)?;
    let modified = before.modified().map_err(io_error)?;
    let header = read_header(&mut file)?;
    let after = file.metadata().map_err(io_error)?;
    if before.len() != after.len()
        || modified != after.modified().map_err(io_error)?
        || opened_file_path(&file)? != path
    {
        return Err(AppError::new(
            ErrorCode::Conflict,
            "读取期间文件已变化，请重新打开。",
        ));
    }
    let identity = identify(&file, &path);
    let mut hash = Sha256::new();
    hash.update(identity.revision_tag());
    hash.update(&header);
    let metadata = finish_metadata(&path, &before, hash)?;
    Ok(UnsupportedProbe {
        file,
        path,
        identity,
        metadata,
    })
}

fn read_header(file: &mut File) -> Result<Vec<u8>, AppError> {
    file.seek(SeekFrom::Start(0)).map_err(io_error)?;
    let length = file.metadata().map_err(io_error)?.len();
    let capacity = usize::try_from(length)
        .unwrap_or(usize::MAX)
        .min(PROBE_BYTES);
    let mut header = vec![0; capacity];
    let mut read = 0usize;
    while read < header.len() {
        let count = file.read(&mut header[read..]).map_err(io_error)?;
        if count == 0 {
            break;
        }
        read += count;
    }
    header.truncate(read);
    file.seek(SeekFrom::Start(0)).map_err(io_error)?;
    Ok(header)
}

#[cfg(test)]
mod tests {
    use super::looks_unsupported;

    #[test]
    fn recognizes_common_office_pdf_archive_and_executable_headers() {
        assert!(looks_unsupported(b"%PDF-1.7\n1 0 obj\n"));
        assert!(looks_unsupported(b"\r\n%PDF-1.7\n1 0 obj\n"));
        assert!(looks_unsupported(b"PK\x03\x04\x14\x00\x06\x00"));
        assert!(looks_unsupported(
            b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1\x00\x00"
        ));
        assert!(looks_unsupported(b"\x7FELF\x02\x01\x01\x00"));
        assert!(looks_unsupported(b"7z\xBC\xAF\x27\x1C\x00\x04"));
        assert!(looks_unsupported(b"\x00\x00\x00\x18ftypmp42"));
    }

    #[test]
    fn keeps_ordinary_and_legacy_text_out_of_the_placeholder() {
        assert!(!looks_unsupported("普通 UTF-8 文本\r\n第二行".as_bytes()));
        assert!(!looks_unsupported(b"caf\xC3\xA9\n"));
        assert!(!looks_unsupported(&[0xC4, 0xE3, 0xBA, 0xC3, 0x0A]));
        assert!(!looks_unsupported(&[0xFF, 0xFE, b'A', 0, b'B', 0]));
    }

    #[test]
    fn does_not_treat_utf16_without_bom_or_all_zero_files_as_binary() {
        assert!(!looks_unsupported(b"H\0e\0l\0l\0o\0\n\0"));
        assert!(!looks_unsupported(b"\0H\0e\0l\0l\0o\0\n"));
        assert!(looks_unsupported(&[0; 128]));
        assert!(looks_unsupported(&[b'a', 0, b'b', 1, b'c', 2]));
    }
}
