-- 学位论文 Word -> Markdown：表格分流过滤器
--
-- 目的：
--   1. 不含合并单元格的表格 -> 标准 Markdown 管道表格（GFM pipe table）。
--   2. 含 rowspan / colspan 的表格 -> 保留 HTML table。
--
-- 原因：
--   GFM 管道表格的语法无法表达合并单元格。若把带 rowspan/colspan 的
--   Word 表格强行写成管道表格，合并语义会丢失（被展开成重复单元格），
--   因此这类表格必须回退为 HTML。

-- 判断表格中是否存在跨行或跨列单元格。
local function has_spanning_cell(tbl)
  local found = false

  tbl:walk({
    Cell = function(cell)
      if cell.row_span > 1 or cell.col_span > 1 then
        found = true
      end
    end,
  })

  return found
end

-- 表格是否显式指定了宽度。Word 中设置了列宽的表格在 GFM 管道表格里
-- 无法保留比例，若宽度信息重要则同样回退为 HTML。
local function has_explicit_width(tbl)
  if tbl.attr and tbl.attr.attributes then
    for _, kv in ipairs(tbl.attr.attributes) do
      if kv[1] == "width" or kv[1] == "style" then
        return true
      end
    end
  end
  return false
end

function Table(tbl)
  if has_spanning_cell(tbl) then
    local doc = pandoc.Pandoc({ tbl })
    local html = pandoc.write(doc, "html")
    return pandoc.RawBlock("html", html)
  end

  -- 不带合并单元格：走 Pandoc 原生 Markdown 表格输出。
  return tbl
end
