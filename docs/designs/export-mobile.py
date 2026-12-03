"""Export the mobile design frames as static, inspectable HTML."""

import argparse
from functools import cache
from html import escape
import json
from pathlib import Path
import re


HERE = Path(__file__).resolve().parent
OUT = HERE / 'mobile-html'
DOC = json.loads((HERE / 'Trama.pen').read_text())


def walk(nodes):
  for node in nodes:
    yield node
    yield from walk(node.get('children', []))


NODES = {node['id']: node for node in walk(DOC['children'])}
SCREENS = sorted(
  (node for page in DOC['children'] if page['type'] == 'page'
   for node in page['children'] if re.match(r'^Mobile · \d{2} ', node.get('name', ''))),
  key=lambda node: node['name'],
)
assert [int(node['name'].split()[2]) for node in SCREENS] == list(range(1, 43))


@cache
def icon_paths(package, name):
  assert re.fullmatch(r'[a-z0-9-]+', name), name
  source = (package / 'icons' / f'{name}.svg').read_text()
  return re.search(r'<svg\b[^>]*>(.*?)</svg>', source, re.S)[1].strip().replace('\n  ', '')


def resolve(node, overrides):
  """Apply overrides to descendants, including paths through nested instances."""
  if node['type'] == 'ref':
    component = NODES[node['ref']]
    props = {key: value for key, value in node.items()
             if key not in ('type', 'ref', 'descendants')}
    return resolve({**component, **props}, {**node.get('descendants', {}), **overrides})
  children = []
  for child in node.get('children', []):
    child_id = child['id']
    if child['type'] == 'ref':
      nested = {key.split('/', 1)[1]: value for key, value in overrides.items()
                if key.startswith(f'{child_id}/')}
    else:
      nested = overrides
    children.append(resolve({**child, **overrides.get(child_id, {})}, nested))
  return {**node, 'children': children}


def arbitrary(prop, value):
  return f'[{prop}:{str(value).replace(" ", "_")}]'


def paint(value):
  return f'var(--pen-{value[1:]})' if value.startswith('$') else value


def px(value):
  return f'{value}px'


def render(node, icons, parent=None, depth=2):
  if node.get('enabled') is False:
    return ''
  kind = node['type']
  layout = node.get('layout', 'horizontal')
  name = node.get('name', '')
  classes = []
  style = lambda key, value: classes.append(arbitrary(key, value))
  children = node['children']
  absolute = node.get('layoutPosition') == 'absolute' or parent == 'none'
  tag = 'div'
  width, height = node.get('width'), node.get('height')

  if parent is None:
    tag = 'main'
    classes += ['relative', 'isolate', 'mx-auto', 'w-full', 'max-w-[390px]', 'h-[844px]']
  else:
    if absolute:
      classes.append('absolute')
      if name == 'Scrim':
        classes.append('inset-0')
        width = height = None
      elif width == 390:
        classes.append('inset-x-0')
        classes.append('bottom-0')
        width = None
      elif name == 'FAB':
        classes += ['right-5', 'bottom-[102px]']
      else:
        style('left', px(node.get('x', 0)))
        style('top', px(node.get('y', 0)))
    for axis, value, flow in (('width', width, 'horizontal'), ('height', height, 'vertical')):
      if isinstance(value, (int, float)):
        style(axis, px(value))
      elif value == 'fill_container':
        if parent == flow and not absolute:
          classes += ['flex-1', 'min-w-0' if axis == 'width' else 'min-h-0']
        else:
          classes.append('w-full' if axis == 'width' else 'h-full')
    if not absolute and ((parent == 'horizontal' and isinstance(width, (int, float))) or
                         (parent == 'vertical' and height != 'fill_container')):
      classes.append('shrink-0')

  if kind == 'frame' and children:
    if name == 'M Tab bar':
      tag = 'nav'
    elif name == 'M Header':
      tag = 'header'
    if layout == 'none':
      if not absolute and parent is not None:
        classes.append('relative')
    else:
      classes.append('flex')
      if layout == 'vertical':
        classes.append('flex-col')
      if name == 'Lanes':
        classes.append('overflow-x-auto')
      elif height == 'fill_container' and parent == 'vertical':
        classes.append('overflow-y-auto')
      for key, prefix in [('alignItems', 'items'), ('justifyContent', 'justify')]:
        if node.get(key):
          classes.append(f'{prefix}-{node[key]}')
      if node.get('gap'):
        style('gap', px(node['gap']))
  if node.get('clip') and not any(value.startswith('overflow-') for value in classes):
    classes.append('overflow-hidden')
  for key, prop in [('padding', 'padding'), ('cornerRadius', 'border-radius')]:
    if key in node:
      values = node[key] if isinstance(node[key], list) else [node[key]]
      style(prop, ' '.join(map(px, values)))
  if effect := node.get('effect'):
    offset = effect['offset']
    style('box-shadow', f'{px(offset["x"])} {px(offset["y"])} {px(effect["blur"])} {paint(effect["color"])}')
  if 'opacity' in node:
    style('opacity', node['opacity'])
  if fill := node.get('fill'):
    style('color' if kind in ('text', 'icon') else 'background-color', paint(fill))
  if stroke := node.get('stroke'):
    stroke_width = node.get('strokeWidth', 1)
    if isinstance(stroke_width, dict):
      for side, value in stroke_width.items():
        style(f'border-{side}', f'{px(value)} solid {paint(stroke)}')
    else:
      style('border', f'{px(stroke_width)} solid {paint(stroke)}')

  extra = ''
  if kind == 'text':
    tag = 'h1' if name == 'Title' and node['fontSize'] >= 24 else 'span'
    classes += ['whitespace-pre-wrap', 'leading-[1.2]']
    for key, prop, transform in [
      ('fontFamily', 'font-family', paint), ('fontSize', 'font-size', px),
      ('fontWeight', 'font-weight', str), ('fontStyle', 'font-style', str),
      ('letterSpacing', 'letter-spacing', px), ('textAlign', 'text-align', str),
    ]:
      if key in node:
        style(prop, transform(node[key]))
    if 'lineHeight' in node:
      classes.remove('leading-[1.2]')
      style('line-height', node['lineHeight'])
    body = escape(node.get('content', ''))
  elif kind == 'icon':
    icon = node['icon']
    tag = 'svg'
    extra = (' aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
             ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round"')
    body = icon_paths(icons, icon)
    classes.append('shrink-0')
  else:
    assert kind in ('frame', 'rectangle'), kind
    body = ''.join(render(child, icons, layout, depth + 1) for child in children)
    if body:
      body = '\n' + body + '  ' * depth
  classes = ' '.join(dict.fromkeys(classes))
  label = f' data-layer="{escape(name)}"' if name else ''
  return f'{"  " * depth}<{tag} class="{escape(classes)}"{label}{extra}>{body}</{tag}>\n'


def document(title, body):
  return f'''<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{escape(title)} | Trama mobile designs</title>
    <link rel="stylesheet" href="preview.css">
  </head>
  <body class="bg-neutral-950 text-neutral-100">
{body}  </body>
</html>
'''


def write_export(icons):
  OUT.mkdir(exist_ok=True)
  links = []
  for screen in SCREENS:
    _, title = screen['name'].split(' · ', 1)
    slug = re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-')
    content = render(resolve(screen, {}), icons)
    links.append(f'        <li><a class="block rounded border border-neutral-700 p-3 hover:bg-neutral-800" href="{slug}.html">{escape(title)}</a></li>')
    (OUT / f'{slug}.html').write_text(document(title, content))

  (OUT / 'lucide-LICENSE.txt').write_text((icons / 'LICENSE').read_text())
  theme = {'mode': 'dark', 'primary': 'amber'}
  tokens = []
  for name, variable in DOC['variables'].items():
    value = variable['value']
    if isinstance(value, list):
      value = next((entry['value'] for entry in value
                    if all(theme.get(k) == v for k, v in entry.get('theme', {}).items())), None)
    if value is not None:
      if variable['type'] == 'string':
        fallback = 'monospace' if name.endswith('mono') else 'serif' if name.endswith('serif') else 'sans-serif'
        value = f'"{value}", {fallback}'
      tokens.append(f'  --pen-{name}: {value};')
  (OUT / 'tokens.css').write_text(':root {\n' + '\n'.join(tokens) + '\n}\n')
  listing = '\n'.join(links)
  (OUT / 'index.html').write_text(document('Mobile screens', f'''    <main class="mx-auto max-w-3xl space-y-4 p-5">
      <h1 class="text-2xl font-semibold">Trama · Mobile screens</h1>
      <p class="text-neutral-300">Static design references from Trama.pen.</p>
      <ol class="grid gap-2 sm:grid-cols-2">
{listing}
      </ol>
    </main>
'''))


if __name__ == '__main__':
  parser = argparse.ArgumentParser(description=__doc__)
  parser.add_argument('lucide_static', type=Path, help='Path to the lucide-static npm package')
  write_export(parser.parse_args().lucide_static)
