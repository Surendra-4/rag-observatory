"""
The code that goes along with a pipeline. The server reads it as text and never runs it.

:mod:`common` is what the site does, written so that it needs none of the site. ``with_langchain.py`` and
``with_llamaindex.py`` are the parts that those libraries do, and need them installed (``requirements-export.txt``).
Each of the two adds to the class ``Pipeline`` of ``common.py``; in an exported file they are one.

``src/pipelines/export/code.py`` takes out of these files what a pipeline needs. Two kinds of lines tell it how, and
are gone in what a person gets:

* ``#: if sent.variety`` to ``#: end``: only for a pipeline with that option (``src/pipelines/registry.py``), or that needs
  one of the things named in ``code.needs``. ``and``, ``or`` and ``not`` do what they say, in that order of strength.
* ``#: settings`` to ``#: end``: each line is a setting by its path, and gets the value that the pipeline has there.

A function that nothing calls any more is left out by itself, and so is an import.
"""
