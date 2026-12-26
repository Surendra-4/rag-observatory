"""
Pipelines of one's own: a choice at every stage, from the text of a file to the answer.

* :mod:`src.pipelines.spec`       what a pipeline is, in one value
* :mod:`src.pipelines.contracts`  what goes from one stage to the next, and what each stage has to do
* :mod:`src.pipelines.registry`   every option there is, with the file it is in

Without a pipeline in a request nothing in here runs: files are cut and searched by
:class:`src.rag_pipeline.RAGPipeline` as ever. All of it is behind
``RAG_PIPELINES__ENABLED``.
"""
