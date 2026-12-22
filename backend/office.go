package main

import (
	"archive/zip"
	"bytes"
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func colRefToIndex(ref string) int {
	idx := 0
	for _, ch := range ref {
		if ch >= 'A' && ch <= 'Z' {
			idx = idx*26 + int(ch-'A'+1)
		} else if ch >= 'a' && ch <= 'z' {
			idx = idx*26 + int(ch-'a'+1)
		} else {
			break
		}
	}
	if idx <= 0 {
		return 0
	}
	return idx - 1
}

func indexToColRef(col int) string {
	res := ""
	c := col + 1
	for c > 0 {
		c--
		res = string(rune('A'+(c%26))) + res
		c /= 26
	}
	return res
}

func parseXLSX(data []byte) ([][]string, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	files := map[string]*zip.File{}
	for _, f := range zr.File {
		files[f.Name] = f
	}

	readZipBytes := func(name string) ([]byte, error) {
		f, ok := files[name]
		if !ok {
			return nil, os.ErrNotExist
		}
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		defer rc.Close()
		return io.ReadAll(io.LimitReader(rc, 10*1024*1024))
	}

	var sharedStrings []string
	if ssRaw, err := readZipBytes("xl/sharedStrings.xml"); err == nil {
		type siNode struct {
			T string `xml:"t"`
			R []struct {
				T string `xml:"t"`
			} `xml:"r"`
		}
		var sst struct {
			SI []siNode `xml:"si"`
		}
		if xml.Unmarshal(ssRaw, &sst) == nil {
			for _, si := range sst.SI {
				if si.T != "" || len(si.R) == 0 {
					sharedStrings = append(sharedStrings, si.T)
				} else {
					var sb strings.Builder
					for _, r := range si.R {
						sb.WriteString(r.T)
					}
					sharedStrings = append(sharedStrings, sb.String())
				}
			}
		}
	}

	sheetRaw, err := readZipBytes("xl/worksheets/sheet1.xml")
	if err != nil {
		return nil, fmt.Errorf("sheet1.xml not found")
	}

	type cellXML struct {
		R  string `xml:"r,attr"`
		T  string `xml:"t,attr"`
		V  string `xml:"v"`
		IS struct {
			T string `xml:"t"`
		} `xml:"is"`
	}
	type rowXML struct {
		Cells []cellXML `xml:"c"`
	}
	var ws struct {
		SheetData struct {
			Rows []rowXML `xml:"row"`
		} `xml:"sheetData"`
	}
	if err := xml.Unmarshal(sheetRaw, &ws); err != nil {
		return nil, err
	}

	rows := make([][]string, 0, len(ws.SheetData.Rows))
	maxCols := 0
	for _, r := range ws.SheetData.Rows {
		row := []string{}
		for ci, c := range r.Cells {
			colIdx := ci
			if c.R != "" {
				colIdx = colRefToIndex(c.R)
			}
			for len(row) <= colIdx {
				row = append(row, "")
			}
			val := c.V
			switch c.T {
			case "s":
				if idx, err := strconv.Atoi(strings.TrimSpace(c.V)); err == nil && idx >= 0 && idx < len(sharedStrings) {
					val = sharedStrings[idx]
				}
			case "inlineStr":
				val = c.IS.T
			}
			row[colIdx] = val
		}
		if len(row) > maxCols {
			maxCols = len(row)
		}
		rows = append(rows, row)
	}
	if maxCols > 0 {
		for i := range rows {
			for len(rows[i]) < maxCols {
				rows[i] = append(rows[i], "")
			}
		}
	}
	return rows, nil
}

func escapeXMLText(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

func buildXLSX(rows [][]string) ([]byte, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	writePart := func(name, content string) error {
		w, err := zw.Create(name)
		if err != nil {
			return err
		}
		_, err = w.Write([]byte(content))
		return err
	}

	if err := writePart("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`); err != nil {
		return nil, err
	}
	if err := writePart("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}
	if err := writePart("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`); err != nil {
		return nil, err
	}
	if err := writePart("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	var sb strings.Builder
	sb.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`)
	sb.WriteString(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`)
	for ri, row := range rows {
		sb.WriteString(fmt.Sprintf(`<row r="%d">`, ri+1))
		for ci, cell := range row {
			ref := fmt.Sprintf("%s%d", indexToColRef(ci), ri+1)
			trimmed := strings.TrimSpace(cell)
			if trimmed != "" && !strings.HasPrefix(trimmed, "0") || trimmed == "0" {
				if _, err := strconv.ParseFloat(trimmed, 64); err == nil {
					sb.WriteString(fmt.Sprintf(`<c r="%s"><v>%s</v></c>`, ref, escapeXMLText(trimmed)))
					continue
				}
			}
			sb.WriteString(fmt.Sprintf(`<c r="%s" t="inlineStr"><is><t>%s</t></is></c>`, ref, escapeXMLText(cell)))
		}
		sb.WriteString(`</row>`)
	}
	sb.WriteString(`</sheetData></worksheet>`)
	if err := writePart("xl/worksheets/sheet1.xml", sb.String()); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func parseDOCX(data []byte) ([]string, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	var docFile *zip.File
	for _, f := range zr.File {
		if f.Name == "word/document.xml" {
			docFile = f
			break
		}
	}
	if docFile == nil {
		return nil, fmt.Errorf("word/document.xml not found")
	}
	rc, err := docFile.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	raw, err := io.ReadAll(io.LimitReader(rc, 10*1024*1024))
	if err != nil {
		return nil, err
	}

	dec := xml.NewDecoder(bytes.NewReader(raw))
	var paragraphs []string
	var cur strings.Builder
	inP := false
	inT := false
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch el := tok.(type) {
		case xml.StartElement:
			if el.Name.Local == "p" {
				inP = true
				cur.Reset()
			} else if inP && el.Name.Local == "t" {
				inT = true
			}
		case xml.CharData:
			if inP && inT {
				cur.Write(el)
			}
		case xml.EndElement:
			if el.Name.Local == "t" {
				inT = false
			} else if el.Name.Local == "p" && inP {
				paragraphs = append(paragraphs, cur.String())
				inP = false
			}
		}
	}
	return paragraphs, nil
}

func buildDOCX(paragraphs []string) ([]byte, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	writePart := func(name, content string) error {
		w, err := zw.Create(name)
		if err != nil {
			return err
		}
		_, err = w.Write([]byte(content))
		return err
	}

	if err := writePart("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`); err != nil {
		return nil, err
	}
	if err := writePart("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	var sb strings.Builder
	sb.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`)
	sb.WriteString(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`)
	for _, p := range paragraphs {
		sb.WriteString(`<w:p><w:r><w:t xml:space="preserve">`)
		sb.WriteString(escapeXMLText(p))
		sb.WriteString(`</w:t></w:r></w:p>`)
	}
	sb.WriteString(`</w:body></w:document>`)
	if err := writePart("word/document.xml", sb.String()); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func handleOfficeOpen(w http.ResponseWriter, r *http.Request) {
	reqPath := strings.TrimSpace(r.URL.Query().Get("path"))
	target, err := safePathForReq(r, reqPath)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	info, err := os.Stat(target)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	if info.Size() > 10*1024*1024 {
		writeErr(w, http.StatusBadRequest, "file exceeds 10 MB limit")
		return
	}
	data, err := os.ReadFile(target)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	ext := strings.ToLower(filepath.Ext(target))
	switch ext {
	case ".csv", ".tsv":
		cr := csv.NewReader(bytes.NewReader(data))
		if ext == ".tsv" {
			cr.Comma = '\t'
		}
		cr.FieldsPerRecord = -1
		rows, err := cr.ReadAll()
		if err != nil {
			writeErr(w, http.StatusBadRequest, "CSV parse failed: "+err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"kind": "sheet", "path": reqPath, "rows": rows})
	case ".xlsx":
		rows, err := parseXLSX(data)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "XLSX parse failed: "+err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"kind": "sheet", "path": reqPath, "rows": rows})
	case ".docx":
		paras, err := parseDOCX(data)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "DOCX parse failed: "+err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"kind":       "doc",
			"path":       reqPath,
			"paragraphs": paras,
			"content":    strings.Join(paras, "\n\n"),
		})
	default:
		writeJSON(w, http.StatusOK, map[string]any{
			"kind":    "doc",
			"path":    reqPath,
			"content": string(data),
		})
	}
}

func handleOfficeSave(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Path    string     `json:"path"`
		Kind    string     `json:"kind"`
		Rows    [][]string `json:"rows"`
		Content string     `json:"content"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 10*1024*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	target, err := safePathForReq(r, req.Path)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	ext := strings.ToLower(filepath.Ext(target))
	var outBytes []byte
	switch ext {
	case ".csv", ".tsv":
		var buf bytes.Buffer
		cw := csv.NewWriter(&buf)
		if ext == ".tsv" {
			cw.Comma = '\t'
		}
		if err := cw.WriteAll(req.Rows); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		outBytes = buf.Bytes()
	case ".xlsx":
		b, err := buildXLSX(req.Rows)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		outBytes = b
	case ".docx":
		paras := strings.Split(strings.ReplaceAll(req.Content, "\r\n", "\n"), "\n")
		b, err := buildDOCX(paras)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		outBytes = b
	default:
		outBytes = []byte(req.Content)
	}

	if err := os.WriteFile(target, outBytes, 0644); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	logAudit(r, "office_save", req.Path, fmt.Sprintf("bytes=%d", len(outBytes)))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": req.Path, "bytes": len(outBytes)})
}
