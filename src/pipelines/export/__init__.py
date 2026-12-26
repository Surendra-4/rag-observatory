"""
Taking a pipeline, or a measurement, out of the site.

* :mod:`~src.pipelines.export.file`        ``name.pipeline.json``, written and read back
* :mod:`~src.pipelines.export.mapping`     what each option becomes in LangChain and in LlamaIndex
* :mod:`~src.pipelines.export.code`        one file of Python out of the parts that a pipeline needs
* :mod:`~src.pipelines.export.langchain`   what is said to people who take it to LangChain
* :mod:`~src.pipelines.export.llamaindex`  and to LlamaIndex
* :mod:`~src.pipelines.export.runs`        a measurement as RAGAS reads it, and as a table
* ``parts/``                               the code that goes along; the server never runs it

A link holds the pipeline itself and is made in the browser (``frontend/src/lib/pipelines/link.ts``): no server is told.
"""
