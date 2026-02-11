import JSZip from 'jszip'
import type {
  PptDeckFile,
  PptElement,
  PptImageElement,
  PptLineElement,
  PptPenElement,
  PptShapeElement,
  PptTableElement,
  PptTextElement
} from './types'

const EMU_PER_PX = 914400 / 96
const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

const xmlEscape = (value: string) => {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

const toEmu = (px: number) => Math.round(px * EMU_PER_PX)
const toLineWidthEmu = (px: number) => Math.max(1, Math.round(px * EMU_PER_PX))

const normalizeHex = (value: string | undefined, fallback: string) => {
  const raw = (value ?? fallback).trim()
  if (!raw) return fallback
  if (raw.startsWith('#')) {
    const hex = raw.slice(1)
    if (hex.length === 3) {
      return (hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]).toUpperCase()
    }
    if (hex.length >= 6) {
      return hex.slice(0, 6).toUpperCase()
    }
  }
  return fallback
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

const toAlphaVal = (opacity: number | undefined): number | null => {
  if (opacity == null) return null
  const clamped = clamp01(opacity)
  if (clamped >= 0.999) return null
  return Math.round(clamped * 100000)
}

const buildSrgbClrXml = (hex: string, opacity: number | undefined) => {
  const alpha = toAlphaVal(opacity)
  if (alpha == null) return `<a:srgbClr val="${hex}"/>`
  return `<a:srgbClr val="${hex}"><a:alpha val="${alpha}"/></a:srgbClr>`
}

const buildSolidFillXml = (hex: string, opacity: number | undefined) => {
  return `<a:solidFill>${buildSrgbClrXml(hex, opacity)}</a:solidFill>`
}

const parseDataUrl = (dataUrl: string): { mime: string; base64: string } | null => {
  const match = /^data:([^;,]+);base64,(.+)$/i.exec(dataUrl)
  if (!match) return null
  return { mime: match[1], base64: match[2] }
}

const base64ToBytes = (base64: string): Uint8Array => {
  const bin = atob(base64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

const maybeConvertWebpToPng = async (
  mime: string,
  bytes: Uint8Array
): Promise<{ mime: string; ext: string; bytes: Uint8Array }> => {
  if (mime !== 'image/webp') {
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : mime === 'image/gif' ? 'gif' : 'png'
    return { mime, ext, bytes }
  }

  const blob = new Blob([bytes], { type: mime })
  const url = URL.createObjectURL(blob)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('Failed to decode webp image'))
      img.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth || image.width
    canvas.height = image.naturalHeight || image.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable')
    ctx.drawImage(image, 0, 0)
    const pngBytes = await new Promise<Uint8Array>((resolve, reject) => {
      canvas.toBlob(
        blobOut => {
          if (!blobOut) {
            reject(new Error('Failed to encode png'))
            return
          }
          blobOut.arrayBuffer().then(buf => resolve(new Uint8Array(buf))).catch(reject)
        },
        'image/png',
        0.92
      )
    })
    return { mime: 'image/png', ext: 'png', bytes: pngBytes }
  } finally {
    URL.revokeObjectURL(url)
  }
}

const buildRootRels = () => {
  return `${XML_HEADER}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`
}

const buildCoreProps = (title: string, nowIso: string) => {
  return `${XML_HEADER}
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:dcterms="http://purl.org/dc/terms/"
  xmlns:dcmitype="http://purl.org/dc/dcmitype/"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${xmlEscape(title || 'Presentation')}</dc:title>
  <dc:creator>pdfviewer</dc:creator>
  <cp:lastModifiedBy>pdfviewer</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>
</cp:coreProperties>`
}

const buildAppProps = (slideCount: number) => {
  return `${XML_HEADER}
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"
  xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>pdfviewer</Application>
  <Slides>${slideCount}</Slides>
  <PresentationFormat>Custom</PresentationFormat>
  <Company></Company>
  <AppVersion>1.0</AppVersion>
</Properties>`
}

const buildPresentationXml = (slideCount: number, slideSizeEmu: { cx: number; cy: number }) => {
  const sldIds = Array.from({ length: slideCount }).map((_, idx) => {
    const relId = `rId${idx + 2}`
    const sldId = 256 + idx
    return `    <p:sldId id="${sldId}" r:id="${relId}"/>`
  })
  return `${XML_HEADER}
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst>
    <p:sldMasterId id="2147483648" r:id="rId1"/>
  </p:sldMasterIdLst>
  <p:sldIdLst>
${sldIds.join('\n')}
  </p:sldIdLst>
  <p:sldSz cx="${slideSizeEmu.cx}" cy="${slideSizeEmu.cy}" type="screen16x9"/>
  <p:notesSz cx="6858000" cy="9144000"/>
  <p:defaultTextStyle>
    <a:defPPr>
      <a:defRPr sz="1800"/>
    </a:defPPr>
  </p:defaultTextStyle>
</p:presentation>`
}

const buildPresentationRels = (slideCount: number) => {
  const slideRels = Array.from({ length: slideCount }).map((_, idx) => {
    const relId = `rId${idx + 2}`
    return `  <Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`
  })
  const extraOffset = slideCount + 2
  return `${XML_HEADER}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
${slideRels.join('\n')}
  <Relationship Id="rId${extraOffset}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>
  <Relationship Id="rId${extraOffset + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/>
  <Relationship Id="rId${extraOffset + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>
</Relationships>`
}

const buildPresProps = () => {
  return `${XML_HEADER}
<p:presentationPr xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:extLst/>
</p:presentationPr>`
}

const buildViewProps = () => {
  return `${XML_HEADER}
<p:viewPr xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:normalViewPr>
    <p:restoredLeft sz="15620"/>
    <p:restoredTop sz="94660"/>
  </p:normalViewPr>
  <p:slideViewPr>
    <p:cSldViewPr>
      <p:cViewPr varScale="1"/>
      <p:guideLst/>
    </p:cSldViewPr>
  </p:slideViewPr>
  <p:outlineViewPr>
    <p:cViewPr varScale="1"/>
  </p:outlineViewPr>
  <p:notesTextViewPr>
    <p:cViewPr varScale="1"/>
  </p:notesTextViewPr>
  <p:gridSpacing cx="720" cy="720"/>
</p:viewPr>`
}

const buildTableStyles = () => {
  return `${XML_HEADER}
<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`
}

const buildSlideMasterXml = () => {
  return `${XML_HEADER}
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm>
          <a:off x="0" y="0"/>
          <a:ext cx="0" cy="0"/>
          <a:chOff x="0" y="0"/>
          <a:chExt cx="0" cy="0"/>
        </a:xfrm>
      </p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst>
    <p:sldLayoutId id="2147483649" r:id="rId1"/>
  </p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle>
      <a:lvl1pPr algn="ctr">
        <a:defRPr sz="4400" b="1"/>
      </a:lvl1pPr>
    </p:titleStyle>
    <p:bodyStyle>
      <a:lvl1pPr>
        <a:defRPr sz="2400"/>
      </a:lvl1pPr>
    </p:bodyStyle>
    <p:otherStyle>
      <a:lvl1pPr>
        <a:defRPr sz="1800"/>
      </a:lvl1pPr>
    </p:otherStyle>
  </p:txStyles>
</p:sldMaster>`
}

const buildSlideMasterRels = () => {
  return `${XML_HEADER}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
}

const buildSlideLayoutXml = () => {
  return `${XML_HEADER}
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm>
          <a:off x="0" y="0"/>
          <a:ext cx="0" cy="0"/>
          <a:chOff x="0" y="0"/>
          <a:chExt cx="0" cy="0"/>
        </a:xfrm>
      </p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr>
    <a:masterClrMapping/>
  </p:clrMapOvr>
</p:sldLayout>`
}

const buildSlideLayoutRels = () => {
  return `${XML_HEADER}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
}

const buildThemeXml = () => {
  return `${XML_HEADER}
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:srgbClr val="000000"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1F2937"/></a:dk2>
      <a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>
      <a:accent1><a:srgbClr val="F97316"/></a:accent1>
      <a:accent2><a:srgbClr val="38BDF8"/></a:accent2>
      <a:accent3><a:srgbClr val="6366F1"/></a:accent3>
      <a:accent4><a:srgbClr val="10B981"/></a:accent4>
      <a:accent5><a:srgbClr val="EF4444"/></a:accent5>
      <a:accent6><a:srgbClr val="F59E0B"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink>
      <a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont>
        <a:latin typeface="Calibri Light"/>
        <a:ea typeface=""/>
        <a:cs typeface=""/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface=""/>
        <a:cs typeface=""/>
      </a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Office">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:gradFill rotWithShape="1">
          <a:gsLst>
            <a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="50000"/><a:satMod val="300000"/></a:schemeClr></a:gs>
            <a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="20000"/><a:satMod val="200000"/></a:schemeClr></a:gs>
          </a:gsLst>
          <a:lin ang="5400000" scaled="0"/>
        </a:gradFill>
        <a:solidFill><a:schemeClr val="phClr"><a:shade val="95000"/><a:satMod val="170000"/></a:schemeClr></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="28575" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/><a:satMod val="170000"/></a:schemeClr></a:solidFill>
        <a:gradFill rotWithShape="1">
          <a:gsLst>
            <a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="100000"/><a:shade val="100000"/><a:satMod val="130000"/></a:schemeClr></a:gs>
            <a:gs pos="100000"><a:schemeClr val="phClr"><a:tint val="50000"/><a:shade val="50000"/><a:satMod val="350000"/></a:schemeClr></a:gs>
          </a:gsLst>
          <a:lin ang="5400000" scaled="0"/>
        </a:gradFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`
}

const buildContentTypes = (slideCount: number, imageExts: Set<string>) => {
  const slideOverrides = Array.from({ length: slideCount }).map((_, idx) => {
    return `  <Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
  })
  const defaults = [
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '  <Default Extension="xml" ContentType="application/xml"/>'
  ]
  for (const ext of Array.from(imageExts)) {
    if (ext === 'png') defaults.push('  <Default Extension="png" ContentType="image/png"/>')
    if (ext === 'jpg' || ext === 'jpeg') defaults.push('  <Default Extension="jpg" ContentType="image/jpeg"/>')
    if (ext === 'gif') defaults.push('  <Default Extension="gif" ContentType="image/gif"/>')
  }
  // Ensure both jpg and jpeg if used.
  if (imageExts.has('jpg') || imageExts.has('jpeg')) {
    if (!defaults.some(line => line.includes('Extension="jpeg"'))) {
      defaults.push('  <Default Extension="jpeg" ContentType="image/jpeg"/>')
    }
  }

  return `${XML_HEADER}
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
${defaults.join('\n')}
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>
  <Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>
  <Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
${slideOverrides.join('\n')}
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`
}

const buildSlideXml = (elementsXml: string) => {
  return `${XML_HEADER}
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm>
          <a:off x="0" y="0"/>
          <a:ext cx="0" cy="0"/>
          <a:chOff x="0" y="0"/>
          <a:chExt cx="0" cy="0"/>
        </a:xfrm>
      </p:grpSpPr>
${elementsXml}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr>
    <a:masterClrMapping/>
  </p:clrMapOvr>
</p:sld>`
}

const buildSlideRels = (imageRels: { id: string; target: string; mime: string }[]) => {
  const relLines = [
    `  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
  ]
  for (const rel of imageRels) {
    relLines.push(
      `  <Relationship Id="${rel.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${rel.target}"/>`
    )
  }
  return `${XML_HEADER}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${relLines.join('\n')}
</Relationships>`
}

const buildTextShapeXml = (shapeId: number, element: PptTextElement) => {
  const x = toEmu(element.x)
  const y = toEmu(element.y)
  const w = toEmu(element.w)
  const h = toEmu(element.h)
  const color = normalizeHex(element.color, '111827')
  const fontFamily = xmlEscape(element.fontFamily ?? 'Calibri')
  const fontSizePx = element.fontSize ?? 28
  const sz = Math.max(100, Math.round(fontSizePx * 75)) // px -> pt*100 (px*0.75*100)
  const align = element.align === 'center' ? 'ctr' : element.align === 'right' ? 'r' : 'l'
  const opacity = element.opacity

  const paragraphs = (element.text ?? '').split(/\r?\n/)
  const parasXml = paragraphs
    .map(line => {
      const safe = xmlEscape(line)
      if (!safe) {
        return `      <a:p><a:endParaRPr/></a:p>`
      }
      return `      <a:p>
        <a:pPr algn="${align}"/>
        <a:r>
          <a:rPr sz="${sz}"${element.bold ? ' b="1"' : ''}${element.italic ? ' i="1"' : ''}${element.uppercase ? ' cap="all"' : ''}>
            ${buildSolidFillXml(color, opacity)}
            <a:latin typeface="${fontFamily}"/>
          </a:rPr>
          <a:t>${safe}</a:t>
        </a:r>
        <a:endParaRPr/>
      </a:p>`
    })
    .join('\n')

  return `      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="${shapeId}" name="TextBox ${shapeId}"/>
          <p:cNvSpPr txBox="1"/>
          <p:nvPr/>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm>
            <a:off x="${x}" y="${y}"/>
            <a:ext cx="${w}" cy="${h}"/>
          </a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
          <a:ln><a:noFill/></a:ln>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" rtlCol="0" anchor="t"/>
          <a:lstStyle/>
${parasXml}
        </p:txBody>
      </p:sp>`
}

const buildShapeXml = (shapeId: number, element: PptShapeElement) => {
  const x = toEmu(element.x)
  const y = toEmu(element.y)
  const w = toEmu(element.w)
  const h = toEmu(element.h)
  const opacity = element.opacity
  const stroke = normalizeHex(element.stroke, '111827')
  const fillRaw = (element.fill ?? '').trim().toLowerCase()
  const fillHex = fillRaw && fillRaw !== 'transparent' ? normalizeHex(element.fill, 'F3F4F6') : null
  const fillXml = fillHex ? buildSolidFillXml(fillHex, opacity) : '<a:noFill/>'
  const strokeWidthPx = element.strokeWidth ?? 2
  const strokeXml =
    strokeWidthPx <= 0
      ? '<a:ln><a:noFill/></a:ln>'
      : `<a:ln w="${toLineWidthEmu(strokeWidthPx)}">${buildSolidFillXml(stroke, opacity)}</a:ln>`
  const geom = element.type === 'ellipse' ? 'ellipse' : element.type === 'triangle' ? 'triangle' : 'rect'
  return `      <p:sp>
	        <p:nvSpPr>
	          <p:cNvPr id="${shapeId}" name="Shape ${shapeId}"/>
	          <p:cNvSpPr/>
	          <p:nvPr/>
	        </p:nvSpPr>
	        <p:spPr>
	          <a:xfrm>
	            <a:off x="${x}" y="${y}"/>
	            <a:ext cx="${w}" cy="${h}"/>
	          </a:xfrm>
	          <a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom>
	          ${fillXml}
	          ${strokeXml}
	        </p:spPr>
	      </p:sp>`
}

const buildLineXml = (shapeId: number, element: PptLineElement) => {
  const dx = element.x2 - element.x1
  const dy = element.y2 - element.y1
  const minX = Math.min(element.x1, element.x2)
  const minY = Math.min(element.y1, element.y2)
  const cx = Math.max(1, toEmu(Math.abs(dx)))
  const cy = Math.max(1, toEmu(Math.abs(dy)))
  const offX = toEmu(minX)
  const offY = toEmu(minY)
  const flipH = dx < 0 ? ' flipH="1"' : ''
  const flipV = dy < 0 ? ' flipV="1"' : ''

  const stroke = normalizeHex(element.stroke, '111827')
  const strokeW = toLineWidthEmu(element.strokeWidth ?? 4)
  const opacity = element.opacity
  const arrow = element.type === 'arrow'
    ? '<a:headEnd type="triangle" w="med" len="med"/>'
    : ''

  return `      <p:cxnSp>
        <p:nvCxnSpPr>
          <p:cNvPr id="${shapeId}" name="Connector ${shapeId}"/>
          <p:cNvCxnSpPr/>
          <p:nvPr/>
        </p:nvCxnSpPr>
	        <p:spPr>
	          <a:xfrm${flipH}${flipV}>
	            <a:off x="${offX}" y="${offY}"/>
	            <a:ext cx="${cx}" cy="${cy}"/>
	          </a:xfrm>
	          <a:prstGeom prst="line"><a:avLst/></a:prstGeom>
	          <a:ln w="${strokeW}">
	            ${buildSolidFillXml(stroke, opacity)}
	            <a:prstDash val="solid"/>
	            ${arrow}
	          </a:ln>
	        </p:spPr>
	      </p:cxnSp>`
}

const buildTableOutlineXml = (shapeId: number, element: PptTableElement) => {
  const x = toEmu(element.x)
  const y = toEmu(element.y)
  const w = toEmu(element.w)
  const h = toEmu(element.h)
  const opacity = element.opacity
  const stroke = normalizeHex(element.stroke, '111827')
  const strokeW = toLineWidthEmu(element.strokeWidth ?? 2)
  const fillRaw = (element.fill ?? '').trim().toLowerCase()
  const fillHex = fillRaw && fillRaw !== 'transparent' ? normalizeHex(element.fill, 'FFFFFF') : null
  const fillXml = fillHex
    ? buildSolidFillXml(fillHex, opacity)
    : `<a:noFill/>`

  return `      <p:sp>
	        <p:nvSpPr>
	          <p:cNvPr id="${shapeId}" name="Table ${shapeId}"/>
          <p:cNvSpPr/>
          <p:nvPr/>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm>
            <a:off x="${x}" y="${y}"/>
            <a:ext cx="${w}" cy="${h}"/>
          </a:xfrm>
	          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
	          ${fillXml}
	          <a:ln w="${strokeW}">${buildSolidFillXml(stroke, opacity)}</a:ln>
	        </p:spPr>
	      </p:sp>`
}

const buildTableXml = (shapeIdStart: number, element: PptTableElement): { parts: string[]; nextShapeId: number } => {
  const rows = Math.max(1, Math.round(element.rows ?? 3))
  const cols = Math.max(1, Math.round(element.cols ?? 4))
  const parts: string[] = [buildTableOutlineXml(shapeIdStart, element)]
  let nextId = shapeIdStart + 1

  const stroke = element.stroke
  const strokeWidth = element.strokeWidth ?? 2
  const opacity = element.opacity
  const cellW = element.w / cols
  const cellH = element.h / rows

  for (let c = 1; c < cols; c += 1) {
    const x = element.x + cellW * c
    parts.push(
      buildLineXml(nextId, {
        id: `${shapeIdStart}-c-${c}`,
        type: 'line',
        x1: x,
        y1: element.y,
        x2: x,
        y2: element.y + element.h,
        stroke,
        strokeWidth,
        opacity
      })
    )
    nextId += 1
  }

  for (let r = 1; r < rows; r += 1) {
    const y = element.y + cellH * r
    parts.push(
      buildLineXml(nextId, {
        id: `${shapeIdStart}-r-${r}`,
        type: 'line',
        x1: element.x,
        y1: y,
        x2: element.x + element.w,
        y2: y,
        stroke,
        strokeWidth,
        opacity
      })
    )
    nextId += 1
  }

  return { parts, nextShapeId: nextId }
}

const buildPenXml = (shapeIdStart: number, element: PptPenElement): { parts: string[]; nextShapeId: number } => {
  const points = element.points ?? []
  if (points.length < 2) return { parts: [], nextShapeId: shapeIdStart }
  const stroke = element.stroke
  const strokeWidth = element.strokeWidth ?? 4
  const opacity = element.opacity
  const parts: string[] = []
  let nextId = shapeIdStart
  for (let idx = 0; idx < points.length - 1; idx += 1) {
    const a = points[idx]
    const b = points[idx + 1]
    parts.push(
      buildLineXml(nextId, {
        id: `${shapeIdStart}-p-${idx}`,
        type: 'line',
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        stroke,
        strokeWidth,
        opacity
      })
    )
    nextId += 1
  }
  return { parts, nextShapeId: nextId }
}

const buildImageXml = (shapeId: number, element: PptImageElement, embedRelId: string) => {
  const x = toEmu(element.x)
  const y = toEmu(element.y)
  const w = toEmu(element.w)
  const h = toEmu(element.h)
  const alpha = toAlphaVal(element.opacity)
  const alphaXml = alpha == null ? '' : `<a:alphaModFix amt="${alpha}"/>`
  return `      <p:pic>
	        <p:nvPicPr>
	          <p:cNvPr id="${shapeId}" name="Picture ${shapeId}"/>
	          <p:cNvPicPr/>
	          <p:nvPr/>
	        </p:nvPicPr>
	        <p:blipFill>
	          <a:blip r:embed="${embedRelId}" cstate="print">${alphaXml}</a:blip>
	          <a:stretch><a:fillRect/></a:stretch>
	        </p:blipFill>
	        <p:spPr>
	          <a:xfrm>
	            <a:off x="${x}" y="${y}"/>
	            <a:ext cx="${w}" cy="${h}"/>
	          </a:xfrm>
	          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
	        </p:spPr>
	      </p:pic>`
}

export const exportDeckToPptxBytes = async (deck: PptDeckFile): Promise<Uint8Array> => {
  const zip = new JSZip()
  const slides = deck.deckData.slides ?? []
  const slideCount = Math.max(1, slides.length)

  const page = deck.deckData.page
  const slideSizeEmu = { cx: toEmu(page.width), cy: toEmu(page.height) }

  const imageExts = new Set<string>()
  let mediaCounter = 1
  const mediaBySrc = new Map<string, { fileName: string; target: string; mime: string; ext: string; bytes: Uint8Array }>()

  for (let idx = 0; idx < slideCount; idx += 1) {
    const slide = slides[idx] ?? { id: String(idx), name: `Slide ${idx + 1}`, elements: [] }
    let shapeId = 2
    let imageRelCounter = 2
    const imageRels: { id: string; target: string; mime: string }[] = []
    const elementXml: string[] = []

    for (const element of slide.elements ?? []) {
      if ((element as PptTextElement).type === 'text') {
        elementXml.push(buildTextShapeXml(shapeId, element as PptTextElement))
        shapeId += 1
        continue
      }
      if (
        (element as PptShapeElement).type === 'rect' ||
        (element as PptShapeElement).type === 'ellipse' ||
        (element as PptShapeElement).type === 'triangle'
      ) {
        elementXml.push(buildShapeXml(shapeId, element as PptShapeElement))
        shapeId += 1
        continue
      }
      if ((element as PptTableElement).type === 'table') {
        const table = buildTableXml(shapeId, element as PptTableElement)
        elementXml.push(...table.parts)
        shapeId = table.nextShapeId
        continue
      }
      if ((element as PptPenElement).type === 'pen') {
        const pen = buildPenXml(shapeId, element as PptPenElement)
        elementXml.push(...pen.parts)
        shapeId = pen.nextShapeId
        continue
      }
      if ((element as PptLineElement).type === 'line' || (element as PptLineElement).type === 'arrow') {
        elementXml.push(buildLineXml(shapeId, element as PptLineElement))
        shapeId += 1
        continue
      }
      if ((element as PptImageElement).type === 'image') {
        const image = element as PptImageElement
        const parsed = parseDataUrl(image.src)
        if (!parsed) continue

        let entry = mediaBySrc.get(image.src)
        if (!entry) {
          const rawBytes = base64ToBytes(parsed.base64)
          const converted = await maybeConvertWebpToPng(parsed.mime, rawBytes)
          const fileName = `image${mediaCounter}.${converted.ext}`
          mediaCounter += 1
          const target = `../media/${fileName}`
          entry = { fileName, target, mime: converted.mime, ext: converted.ext, bytes: converted.bytes }
          mediaBySrc.set(image.src, entry)
          imageExts.add(converted.ext)
        }

        const relId = `rId${imageRelCounter}`
        imageRelCounter += 1
        imageRels.push({ id: relId, target: entry.target, mime: entry.mime })
        elementXml.push(buildImageXml(shapeId, image, relId))
        shapeId += 1
        continue
      }
    }

    zip.file(`ppt/slides/slide${idx + 1}.xml`, buildSlideXml(elementXml.join('\n')))
    zip.file(`ppt/slides/_rels/slide${idx + 1}.xml.rels`, buildSlideRels(imageRels))
  }

  for (const media of mediaBySrc.values()) {
    zip.file(`ppt/media/${media.fileName}`, media.bytes)
  }

  zip.file('_rels/.rels', buildRootRels())
  zip.file('ppt/presentation.xml', buildPresentationXml(slideCount, slideSizeEmu))
  zip.file('ppt/_rels/presentation.xml.rels', buildPresentationRels(slideCount))
  zip.file('ppt/presProps.xml', buildPresProps())
  zip.file('ppt/viewProps.xml', buildViewProps())
  zip.file('ppt/tableStyles.xml', buildTableStyles())
  zip.file('ppt/slideMasters/slideMaster1.xml', buildSlideMasterXml())
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', buildSlideMasterRels())
  zip.file('ppt/slideLayouts/slideLayout1.xml', buildSlideLayoutXml())
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', buildSlideLayoutRels())
  zip.file('ppt/theme/theme1.xml', buildThemeXml())

  const nowIso = new Date().toISOString()
  zip.file('docProps/core.xml', buildCoreProps(deck.title || 'Presentation', nowIso))
  zip.file('docProps/app.xml', buildAppProps(slideCount))
  zip.file('[Content_Types].xml', buildContentTypes(slideCount, imageExts))

  return zip.generateAsync({ type: 'uint8array' })
}
