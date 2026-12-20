//! EXIF (GPS + DateTimeOriginal) and Google Photo Sphere (GPano XMP) APP1 builders.

const SOFTWARE_TAG: &[u8] = b"YaPanoRipper 2.2\0";

/// Converts decimal degrees into `(deg, min, sec_micro)` rationals without 60" rounding overflow.
pub fn gps_dms(value: f64, max_deg: f64) -> ([u32; 2], [u32; 2], [u32; 2]) {
    let abs = if value.is_finite() {
        value.abs().clamp(0.0, max_deg)
    } else {
        0.0
    };
    let total_micro_sec = (abs * 3_600_000_000.0).round() as u64;
    let deg = (total_micro_sec / 3_600_000_000) as u32;
    let rem = total_micro_sec % 3_600_000_000;
    let min = (rem / 60_000_000) as u32;
    let sec = (rem % 60_000_000) as u32;
    ([deg, 1], [min, 1], [sec, 1_000_000])
}

/// Converts a Unix timestamp (seconds) into EXIF ASCII format `"YYYY:MM:DD HH:MM:SS\0"` (20 bytes).
pub fn format_exif_datetime_utc(ts: i64) -> Option<[u8; 20]> {
    if !(0..=4_102_444_800).contains(&ts) {
        return None;
    }
    let days = ts.div_euclid(86_400);
    let secs_of_day = ts.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let min = (secs_of_day % 3600) / 60;
    let sec = secs_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (UTC).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    if !(1970..=2100).contains(&year) {
        return None;
    }

    let formatted = format!("{year:04}:{m:02}:{d:02} {hour:02}:{min:02}:{sec:02}\0");
    let bytes = formatted.as_bytes();
    bytes.try_into().ok()
}

fn put_u16_le(buf: &mut [u8], pos: usize, val: u16) {
    buf[pos..pos + 2].copy_from_slice(&val.to_le_bytes());
}

fn put_u32_le(buf: &mut [u8], pos: usize, val: u32) {
    buf[pos..pos + 4].copy_from_slice(&val.to_le_bytes());
}

fn write_ifd_entry_u32(
    tiff: &mut [u8],
    ifd_base: usize,
    index: usize,
    tag: u16,
    field_type: u16,
    count: u32,
    val_or_offset: u32,
) {
    let pos = ifd_base + 2 + index * 12;
    put_u16_le(tiff, pos, tag);
    put_u16_le(tiff, pos + 2, field_type);
    put_u32_le(tiff, pos + 4, count);
    put_u32_le(tiff, pos + 8, val_or_offset);
}

fn write_ifd_entry_inline(
    tiff: &mut [u8],
    ifd_base: usize,
    index: usize,
    tag: u16,
    field_type: u16,
    count: u32,
    inline: [u8; 4],
) {
    let pos = ifd_base + 2 + index * 12;
    put_u16_le(tiff, pos, tag);
    put_u16_le(tiff, pos + 2, field_type);
    put_u32_le(tiff, pos + 4, count);
    tiff[pos + 8..pos + 12].copy_from_slice(&inline);
}

/// Builds an APP1 EXIF payload (beginning with `b"Exif\0\0"`, suitable for `jpeg_encoder::add_app_segment(1, ...)`).
pub fn build_exif_app1_payload(
    lat: Option<f64>,
    lon: Option<f64>,
    timestamp: Option<i64>,
) -> Option<Vec<u8>> {
    let coords = match (lat, lon) {
        (Some(la), Some(lo))
            if la.is_finite()
                && lo.is_finite()
                && (-90.0..=90.0).contains(&la)
                && (-180.0..=180.0).contains(&lo) =>
        {
            Some((la, lo))
        }
        _ => None,
    };
    let dt_bytes = timestamp.and_then(format_exif_datetime_utc);

    if coords.is_none() && dt_bytes.is_none() {
        return None;
    }

    // IFD0 always writes Software (0x0131), plus optional ExifIFD (0x8769) and GPSInfo (0x8825)
    // sorted strictly in ascending tag order per TIFF 6.0 spec.
    let mut ifd0_count = 1usize;
    if dt_bytes.is_some() {
        ifd0_count += 1;
    }
    if coords.is_some() {
        ifd0_count += 1;
    }

    let ifd0_offset = 8usize;
    let ifd0_size = 2 + ifd0_count * 12 + 4;
    let mut cursor = ifd0_offset + ifd0_size;

    let software_offset = cursor;
    cursor += SOFTWARE_TAG.len();
    if !cursor.is_multiple_of(2) {
        cursor += 1;
    }

    let (exif_ifd_offset, dt_offset) = if dt_bytes.is_some() {
        let exif_off = cursor;
        let exif_size = 2 + 12 + 4; // 1 entry: DateTimeOriginal
        let dt_off = exif_off + exif_size;
        cursor = dt_off + 20;
        (Some(exif_off), Some(dt_off))
    } else {
        (None, None)
    };

    let (gps_ifd_offset, lat_offset, lon_offset) = if coords.is_some() {
        let gps_off = cursor;
        let gps_size = 2 + 5 * 12 + 4;
        let la_off = gps_off + gps_size;
        let lo_off = la_off + 24;
        cursor = lo_off + 24;
        (Some(gps_off), Some(la_off), Some(lo_off))
    } else {
        (None, None, None)
    };

    let mut tiff = vec![0u8; cursor];
    // Little-endian TIFF header ("II", 42, ifd0_offset)
    tiff[0] = b'I';
    tiff[1] = b'I';
    put_u16_le(&mut tiff, 2, 42);
    put_u32_le(&mut tiff, 4, ifd0_offset as u32);

    put_u16_le(&mut tiff, ifd0_offset, ifd0_count as u16);
    let mut idx = 0usize;

    // 0x0131 Software (ASCII)
    write_ifd_entry_u32(
        &mut tiff,
        ifd0_offset,
        idx,
        0x0131,
        2,
        SOFTWARE_TAG.len() as u32,
        software_offset as u32,
    );
    tiff[software_offset..software_offset + SOFTWARE_TAG.len()].copy_from_slice(SOFTWARE_TAG);
    idx += 1;

    // 0x8769 ExifIFDPointer (LONG)
    if let (Some(exif_off), Some(dt_off), Some(dt)) = (exif_ifd_offset, dt_offset, dt_bytes) {
        write_ifd_entry_u32(&mut tiff, ifd0_offset, idx, 0x8769, 4, 1, exif_off as u32);
        idx += 1;

        put_u16_le(&mut tiff, exif_off, 1);
        // 0x9003 DateTimeOriginal (ASCII, 20 bytes)
        write_ifd_entry_u32(&mut tiff, exif_off, 0, 0x9003, 2, 20, dt_off as u32);
        put_u32_le(&mut tiff, exif_off + 2 + 12, 0);
        tiff[dt_off..dt_off + 20].copy_from_slice(&dt);
    }

    // 0x8825 GPSInfoIFDPointer (LONG)
    if let (Some((la, lo)), Some(gps_off), Some(la_off), Some(lo_off)) =
        (coords, gps_ifd_offset, lat_offset, lon_offset)
    {
        write_ifd_entry_u32(&mut tiff, ifd0_offset, idx, 0x8825, 4, 1, gps_off as u32);

        put_u16_le(&mut tiff, gps_off, 5);
        write_ifd_entry_inline(&mut tiff, gps_off, 0, 0x0000, 1, 4, [2, 3, 0, 0]);
        write_ifd_entry_inline(
            &mut tiff,
            gps_off,
            1,
            0x0001,
            2,
            2,
            [if la >= 0.0 { b'N' } else { b'S' }, 0, 0, 0],
        );
        write_ifd_entry_u32(&mut tiff, gps_off, 2, 0x0002, 5, 3, la_off as u32);
        write_ifd_entry_inline(
            &mut tiff,
            gps_off,
            3,
            0x0003,
            2,
            2,
            [if lo >= 0.0 { b'E' } else { b'W' }, 0, 0, 0],
        );
        write_ifd_entry_u32(&mut tiff, gps_off, 4, 0x0004, 5, 3, lo_off as u32);
        put_u32_le(&mut tiff, gps_off + 2 + 5 * 12, 0);

        let write_dms = |buf: &mut [u8], base: usize, dms: ([u32; 2], [u32; 2], [u32; 2])| {
            for (i, pair) in [dms.0, dms.1, dms.2].into_iter().enumerate() {
                put_u32_le(buf, base + i * 8, pair[0]);
                put_u32_le(buf, base + i * 8 + 4, pair[1]);
            }
        };
        write_dms(&mut tiff, la_off, gps_dms(la, 90.0));
        write_dms(&mut tiff, lo_off, gps_dms(lo, 180.0));
    }

    put_u32_le(&mut tiff, ifd0_offset + 2 + ifd0_count * 12, 0);

    let mut payload = Vec::with_capacity(6 + tiff.len());
    payload.extend_from_slice(b"Exif\0\0");
    payload.extend_from_slice(&tiff);
    Some(payload)
}

/// Computes `(full_width, full_height, cropped_top)` for Google Photo Sphere equirectangular metadata.
pub fn compute_gpano_geometry(width: u32, height: u32, pitch_origin_deg: Option<f64>) -> (u32, u32, u32) {
    let full_w = width.max(1);
    let ideal_full_h = (full_w / 2).max(1);
    let full_h = ideal_full_h.max(height);
    let crop_top = if height >= full_h {
        0
    } else if let Some(p) = pitch_origin_deg.filter(|p| p.is_finite() && *p > 0.0 && *p <= 90.0) {
        let raw = (((90.0 - p) / 180.0) * (full_h as f64)).round();
        (raw.max(0.0) as u32).min(full_h - height)
    } else {
        (full_h - height) / 2
    };
    (full_w, full_h, crop_top)
}

/// Builds the raw UTF-8 RDF/XML packet for Google Photo Sphere (`GPano`) 360° metadata.
pub fn build_gpano_xmp_xml(
    width: u32,
    height: u32,
    heading_deg: Option<f64>,
    pitch_origin_deg: Option<f64>,
) -> String {
    let (full_w, full_h, crop_top) = compute_gpano_geometry(width, height, pitch_origin_deg);
    let heading_attr = heading_deg
        .filter(|h| h.is_finite())
        .map(|h| format!("\n      GPano:PoseHeadingDegrees=\"{:.2}\"", h.rem_euclid(360.0)))
        .unwrap_or_default();

    format!(
        "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\
<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">\
<rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\
<rdf:Description rdf:about=\"\" xmlns:GPano=\"http://ns.google.com/photos/1.0/panorama/\"\
\n      GPano:UsePanoramaViewer=\"True\"\
\n      GPano:StitchingSoftware=\"YaPanoRipper 2.2\"\
\n      GPano:ProjectionType=\"equirectangular\"\
\n      GPano:FullPanoWidthPixels=\"{full_w}\"\
\n      GPano:FullPanoHeightPixels=\"{full_h}\"\
\n      GPano:CroppedAreaImageWidthPixels=\"{width}\"\
\n      GPano:CroppedAreaImageHeightPixels=\"{height}\"\
\n      GPano:CroppedAreaLeftPixels=\"0\"\
\n      GPano:CroppedAreaTopPixels=\"{crop_top}\"{heading_attr}/>\
</rdf:RDF>\
</x:xmpmeta>\
<?xpacket end=\"w\"?>"
    )
}

/// Builds an APP1 XMP payload (`b"http://ns.adobe.com/xap/1.0/\0..."`) with GPano 360° sphere tags.
pub fn build_gpano_xmp_app1_payload(
    width: u32,
    height: u32,
    heading_deg: Option<f64>,
    pitch_origin_deg: Option<f64>,
) -> Vec<u8> {
    let xml = build_gpano_xmp_xml(width, height, heading_deg, pitch_origin_deg);
    const XMP_HEADER: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
    let mut payload = Vec::with_capacity(XMP_HEADER.len() + xml.len());
    payload.extend_from_slice(XMP_HEADER);
    payload.extend_from_slice(xml.as_bytes());
    payload
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gps_dms_carries_60_seconds_properly() {
        // 55 deg + 59 min + 59.9999999 sec -> should roll over to 56 deg 0 min 0 sec
        let val = 55.0 + 59.0 / 60.0 + 59.9999999 / 3600.0;
        let (deg, min, sec) = gps_dms(val, 90.0);
        assert_eq!(deg, [56, 1]);
        assert_eq!(min, [0, 1]);
        assert_eq!(sec, [0, 1_000_000]);
    }

    #[test]
    fn exif_datetime_formats_known_epoch() {
        // 2012-07-15 12:00:00 UTC = 1342353600
        let dt = format_exif_datetime_utc(1_342_353_600).unwrap();
        assert_eq!(&dt, b"2012:07:15 12:00:00\0");
    }

    #[test]
    fn gpano_geometry_handles_full_and_cropped_spheres() {
        assert_eq!(compute_gpano_geometry(19712, 9856, Some(0.0)), (19712, 9856, 0));
        // Real Yandex street panorama: 5632 x 1877 with Origin[1] = 30.0
        assert_eq!(compute_gpano_geometry(5632, 1877, Some(30.0)), (5632, 2816, 939));
    }

    #[test]
    fn exif_and_xmp_payloads_fit_app1_limits() {
        let exif = build_exif_app1_payload(Some(55.7558), Some(37.6173), Some(1_750_000_000)).unwrap();
        assert!(exif.starts_with(b"Exif\0\0"));
        assert!(exif.len() < 65_533);

        let xmp = build_gpano_xmp_app1_payload(19712, 9856, Some(103.816), Some(0.0));
        assert!(xmp.starts_with(b"http://ns.adobe.com/xap/1.0/\0"));
        let xmp_str = std::str::from_utf8(&xmp[29..]).unwrap();
        assert!(xmp_str.contains("GPano:ProjectionType=\"equirectangular\""));
        assert!(xmp_str.contains("GPano:PoseHeadingDegrees=\"103.82\""));
    }
}
