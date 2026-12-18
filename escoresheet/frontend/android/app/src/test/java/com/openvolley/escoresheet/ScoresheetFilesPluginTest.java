package com.openvolley.escoresheet;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.io.File;
import java.nio.file.Files;

import org.junit.Test;

/** Open / Share only ever hand out a PDF inside a scoresheet folder. */
public class ScoresheetFilesPluginTest {

    @Test
    public void onlyPdfsInsideTheScoresheetFolders() throws Exception {
        File base = Files.createTempDirectory("ov-files").toFile();
        File root = new File(base, "Documents/OpenVolley/scoresheets");
        assertEquals(true, root.mkdirs());
        File pdf = new File(root, "20261007_382208_MUST-H1_vs_Spatz-H1.pdf");
        Files.write(pdf.toPath(), "%PDF-1.3".getBytes());
        File other = new File(base, "Documents/secret.pdf");
        Files.write(other.toPath(), "%PDF-1.3".getBytes());
        File txt = new File(root, "notes.txt");
        Files.write(txt.toPath(), "x".getBytes());
        File[] roots = { root, null };

        assertEquals(pdf.getCanonicalFile(), ScoresheetFilesPlugin.allowedPdf(pdf.getPath(), roots));
        // outside the folder, through "..", not a PDF, missing, nothing
        assertNull(ScoresheetFilesPlugin.allowedPdf(other.getPath(), roots));
        assertNull(ScoresheetFilesPlugin.allowedPdf(root.getPath() + "/../../secret.pdf", roots));
        assertNull(ScoresheetFilesPlugin.allowedPdf(txt.getPath(), roots));
        assertNull(ScoresheetFilesPlugin.allowedPdf(root.getPath() + "/missing.pdf", roots));
        assertNull(ScoresheetFilesPlugin.allowedPdf("", roots));
        assertNull(ScoresheetFilesPlugin.allowedPdf(null, roots));
    }

    @Test
    public void shareAlsoTakesTheZipAndTheXlsxInsideTheFolder() throws Exception {
        File base = Files.createTempDirectory("ov-share").toFile();
        File root = new File(base, "files/OpenVolley/scoresheets");
        assertEquals(true, root.mkdirs());
        File xlsx = new File(root, "openvolley-games.xlsx");
        Files.write(xlsx.toPath(), "PK".getBytes());
        File zip = new File(root, "match.zip");
        Files.write(zip.toPath(), "PK".getBytes());
        File txt = new File(root, "Game_123_match_info.txt");
        Files.write(txt.toPath(), "x".getBytes());
        File json = new File(root, "MatchData.json");
        Files.write(json.toPath(), "{}".getBytes());
        File log = new File(root, "debug.log");
        Files.write(log.toPath(), "x".getBytes());
        File outsideTxt = new File(base, "files/notes.txt");
        Files.write(outsideTxt.toPath(), "x".getBytes());
        File outside = new File(base, "files/backup.xlsx");
        Files.write(outside.toPath(), "PK".getBytes());
        File[] roots = { root };

        assertEquals(xlsx.getCanonicalFile(), ScoresheetFilesPlugin.allowedFile(xlsx.getPath(), roots, false));
        assertEquals(zip.getCanonicalFile(), ScoresheetFilesPlugin.allowedFile(zip.getPath(), roots, false));
        // Open stays PDF only; never another type or a file outside the folder
        assertNull(ScoresheetFilesPlugin.allowedPdf(xlsx.getPath(), roots));
        // the guest downloads (18.12.2026): .txt and .json inside the folder, nothing else
        assertEquals(txt.getCanonicalFile(), ScoresheetFilesPlugin.allowedFile(txt.getPath(), roots, false));
        assertEquals(json.getCanonicalFile(), ScoresheetFilesPlugin.allowedFile(json.getPath(), roots, false));
        assertNull(ScoresheetFilesPlugin.allowedPdf(txt.getPath(), roots));
        assertNull(ScoresheetFilesPlugin.allowedFile(log.getPath(), roots, false));
        assertNull(ScoresheetFilesPlugin.allowedFile(outsideTxt.getPath(), roots, false));
        assertNull(ScoresheetFilesPlugin.allowedFile(outside.getPath(), roots, false));
        assertEquals("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ScoresheetFilesPlugin.shareType("A.XLSX"));
        assertEquals("application/zip", ScoresheetFilesPlugin.shareType("m.zip"));
        assertEquals("text/plain", ScoresheetFilesPlugin.shareType("x.TXT"));
        assertEquals("application/json", ScoresheetFilesPlugin.shareType("m.json"));
        assertNull(ScoresheetFilesPlugin.shareType("x.log"));
    }
}
